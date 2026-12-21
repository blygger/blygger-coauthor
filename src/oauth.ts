// The agent's OAuth client for one blyg (docs/design.md §4).
//
// Authorization code with S256 PKCE against the studio's own provider, registered
// dynamically as a confidential client (client_secret_basic). It asks for exactly
// `offline_access owner:read owner:draft`: offline_access because the studio issues a
// refresh token only for it, and nothing that publishes, manages or reads private items.
//
// Facts about the studio this relies on (blygger-studio src/oauth.ts, oauth-routes.ts):
// - access tokens last an hour; refresh tokens rotate;
// - every grant ends 30 days after the owner session that approved it was signed in
//   (`grantExpires` in the access token's claims), and refreshing cannot extend it;
// - the consent page lets the owner untick scopes, so the granted set is checked;
// - REST grants must name the API resource at authorization; token requests omit it.
import { createHash, randomBytes } from 'node:crypto';
import type { BlygConfig } from './config.ts';
import type { JsonStore } from './store.ts';

export const REQUESTED_SCOPES = ['offline_access', 'owner:read', 'owner:draft'] as const;
export const REQUIRED_SCOPES = ['owner:read', 'owner:draft'] as const;
/** Scopes a blyg's configuration may add: `owner:publish` for a digest that publishes
 *  itself (Venkat, 2026-12-19). Nothing else ever publishes. */
export const OPTIONAL_SCOPES = ['owner:publish'] as const;
const PENDING_TTL_MS = 10 * 60 * 1000;
const REFRESH_MARGIN_MS = 60 * 1000;
export const WARN_DAYS = 5;

export type GrantState = {
  client?: { clientId: string; clientSecret: string; redirectUri: string; registeredAt: string; scope?: string };
  pending?: Record<string, { verifier: string; createdAt: number }>;
  tokens?: {
    accessToken: string;
    accessExpiresAt: number; // ms
    refreshToken: string;
    scope: string[];
    grantExpires: number | null; // seconds since epoch, from the token's claims
    grantedAt: string;
  };
  status: 'none' | 'granted' | 'expired';
  lastError?: string;
};

export type GrantStatus = {
  blyg: string;
  status: GrantState['status'];
  registered: boolean;
  scope: string[];
  grantExpires: string | null;
  daysLeft: number | null;
  warning: string | null;
  lastError: string | null;
};

type Metadata = { authorization_endpoint: string; token_endpoint: string; registration_endpoint: string; revocation_endpoint?: string };

export class GrantError extends Error {}

const b64url = (buf: Buffer) => buf.toString('base64url');

export function decodeClaims(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1];
  if (!part) return {};
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class Grant {
  readonly blyg: BlygConfig;
  readonly redirectUri: string;
  readonly store: JsonStore<GrantState>;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private metadataCache?: Metadata;
  private refreshing?: Promise<string>;
  /** What this grant asks for: the base scopes plus any the configuration adds. */
  readonly scopes: string[];

  constructor(opts: { blyg: BlygConfig; redirectUri: string; store: JsonStore<GrantState>; fetch?: typeof fetch; now?: () => number; extraScopes?: string[] }) {
    this.blyg = opts.blyg;
    this.scopes = [...REQUESTED_SCOPES, ...(opts.extraScopes ?? []).filter(s => (OPTIONAL_SCOPES as readonly string[]).includes(s))];
    this.redirectUri = opts.redirectUri;
    this.store = opts.store;
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  private state(): GrantState {
    return this.store.read() ?? { status: 'none' };
  }

  get issuer(): string {
    return new URL('studio/auth', this.blyg.origin).href;
  }

  async metadata(): Promise<Metadata> {
    if (this.metadataCache) return this.metadataCache;
    const res = await this.fetchFn(`${this.issuer}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new GrantError(`discovery failed: ${res.status}`);
    const meta = (await res.json()) as Metadata;
    if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.registration_endpoint) throw new GrantError('discovery is missing an endpoint');
    return (this.metadataCache = meta);
  }

  async ensureClient(): Promise<NonNullable<GrantState['client']>> {
    const state = this.state();
    // Registered for this callback and every scope we now ask for; else register again.
    const registered = (state.client?.scope ?? REQUESTED_SCOPES.join(' ')).split(' ');
    if (state.client && state.client.redirectUri === this.redirectUri && this.scopes.every(s => registered.includes(s))) return state.client;
    const meta = await this.metadata();
    const res = await this.fetchFn(meta.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        // A loopback callback is the local one-shot command's own registration (§3.4).
        client_name: isLoopback(this.redirectUri) ? 'coauthor (local)' : 'coauthor',
        client_uri: 'https://github.com/blygger/blygger-coauthor',
        // RFC 8252: an http loopback callback is a native client's. Studios on better-auth
        // 1.7 default dynamic registrations to `web`, which refuses loopback redirects.
        application_type: isLoopback(this.redirectUri) ? 'native' : 'web',
        redirect_uris: [this.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        scope: this.scopes.join(' '),
      }),
    });
    if (!res.ok) throw new GrantError(`client registration failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { client_id?: string; client_secret?: string };
    if (!body.client_id || !body.client_secret) throw new GrantError('registration returned no client secret');
    const client = { clientId: body.client_id, clientSecret: body.client_secret, redirectUri: this.redirectUri, registeredAt: new Date(this.now()).toISOString(), scope: this.scopes.join(' ') };
    this.store.write({ ...state, client, pending: {}, tokens: undefined, status: 'none' });
    return client;
  }

  /** The URL the owner opens to consent. */
  async authorizationUrl(): Promise<string> {
    const client = await this.ensureClient();
    const meta = await this.metadata();
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const stateParam = b64url(randomBytes(24));
    const state = this.state();
    const now = this.now();
    const pending = Object.fromEntries(Object.entries(state.pending ?? {}).filter(([, p]) => now - p.createdAt < PENDING_TTL_MS));
    pending[stateParam] = { verifier, createdAt: now };
    this.store.write({ ...state, pending });
    const url = new URL(meta.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      scope: this.scopes.join(' '),
      state: stateParam,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: this.blyg.api,
    }).toString();
    return url.href;
  }

  /** True when the live grant includes `scope`. */
  holds(scope: string): boolean {
    return this.state().tokens?.scope?.includes(scope) ?? false;
  }

  hasPending(stateParam: string): boolean {
    return Boolean(this.state().pending?.[stateParam]);
  }

  /** Handles the redirect back from the studio. */
  async complete(params: URLSearchParams): Promise<GrantStatus> {
    const stateParam = params.get('state') ?? '';
    const state = this.state();
    const pending = state.pending?.[stateParam];
    if (!pending || this.now() - pending.createdAt >= PENDING_TTL_MS) throw new GrantError('unknown or expired authorization request; start again');
    // Single use, whatever happens next.
    const rest = { ...(state.pending ?? {}) };
    delete rest[stateParam];
    this.store.write({ ...state, pending: rest });
    if (params.get('error')) throw new GrantError(`the studio returned ${params.get('error')}${params.get('error_description') ? ': ' + params.get('error_description') : ''}`);
    const code = params.get('code');
    if (!code) throw new GrantError('no authorization code');
    const client = await this.ensureClient();
    const tokens = await this.tokenRequest(client, { grant_type: 'authorization_code', code, redirect_uri: client.redirectUri, code_verifier: pending.verifier });
    return this.status(tokens);
  }

  private async tokenRequest(client: NonNullable<GrantState['client']>, form: Record<string, string>) {
    const meta = await this.metadata();
    const basic = Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`).toString('base64');
    const res = await this.fetchFn(meta.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${basic}` },
      body: new URLSearchParams(form).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string;
    };
    if (!res.ok || !body.access_token) {
      const message = `token request failed: ${res.status} ${body.error ?? ''} ${body.error_description ?? ''}`.trim();
      if (body.error === 'invalid_grant') {
        const state = this.state();
        this.store.write({ ...state, tokens: undefined, status: 'expired', lastError: message });
      }
      throw new GrantError(message);
    }
    const scope = (body.scope ?? '').split(' ').filter(Boolean);
    const missing = REQUIRED_SCOPES.filter(s => !scope.includes(s));
    if (missing.length) {
      const state = this.state();
      this.store.write({ ...state, tokens: undefined, status: 'none', lastError: `grant lacks ${missing.join(', ')}` });
      throw new GrantError(`the grant lacks ${missing.join(', ')}; approve both read and draft`);
    }
    if (!body.refresh_token) throw new GrantError('no refresh token: offline access was not granted');
    const claims = decodeClaims(body.access_token);
    const grantExpires = typeof claims.grantExpires === 'number' ? claims.grantExpires : null;
    const tokens: NonNullable<GrantState['tokens']> = {
      accessToken: body.access_token,
      accessExpiresAt: this.now() + (body.expires_in ?? 3600) * 1000,
      refreshToken: body.refresh_token,
      scope,
      grantExpires,
      grantedAt: form.grant_type === 'authorization_code' ? new Date(this.now()).toISOString() : (this.state().tokens?.grantedAt ?? new Date(this.now()).toISOString()),
    };
    const state = this.state();
    this.store.write({ ...state, tokens, status: 'granted', lastError: undefined });
    return tokens;
  }

  /** A valid access token, refreshing when needed. Concurrent callers share one refresh,
   *  because refresh tokens rotate and a second use would fail. */
  async accessToken(): Promise<string> {
    const state = this.state();
    if (state.status !== 'granted' || !state.tokens) throw new GrantError(`no grant for ${this.blyg.name} (${state.status}); run the consent flow`);
    if (state.tokens.accessExpiresAt - this.now() > REFRESH_MARGIN_MS) return state.tokens.accessToken;
    this.refreshing ??= (async () => {
      try {
        const client = await this.ensureClient();
        const tokens = await this.tokenRequest(client, { grant_type: 'refresh_token', refresh_token: state.tokens!.refreshToken });
        return tokens.accessToken;
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  status(tokens = this.state().tokens): GrantStatus {
    const state = this.state();
    const grantExpires = tokens?.grantExpires ?? null;
    const daysLeft = grantExpires === null ? null : Math.floor((grantExpires * 1000 - this.now()) / 86_400_000);
    let warning: string | null = null;
    if (state.status === 'expired') warning = 'the grant has expired or was revoked; run the consent flow again';
    else if (daysLeft !== null && daysLeft < WARN_DAYS) warning = `the grant ends in ${daysLeft} day(s); renew it from a fresh studio login for the full 30 days`;
    return {
      blyg: this.blyg.name,
      status: state.status,
      registered: Boolean(state.client),
      scope: tokens?.scope ?? [],
      grantExpires: grantExpires === null ? null : new Date(grantExpires * 1000).toISOString(),
      daysLeft,
      warning,
      lastError: state.lastError ?? null,
    };
  }
}

/** True for a callback on 127.0.0.1, ::1 or localhost. */
export function isLoopback(uri: string): boolean {
  const host = new URL(uri).hostname;
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
}
