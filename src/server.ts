// The coauthor service, in either mode (docs/design.md §3.4).
//   C0: health. C1: the OAuth grant per blyg (/oauth/start, /oauth/callback, /oauth/status).
//   This step: the chat and ticket queue at /app, with the write and copyedit templates.
//
// Host mode (`npm start`, the VM): every route sits behind the host's own gate
// (exe.dev's login), and, when COAUTHOR_PASSWORD_HASH or COAUTHOR_PASSWORD is set, behind
// the app's own password too. Local mode (`npm run local`): binds 127.0.0.1:8765 and
// prints a one-time sign-in link; the grant's callback is the loopback address.
//
// /oauth/callback never needs a session: it is reached by a redirect from the studio, and
// does nothing without a pending single-use state and its PKCE verifier.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from './config.ts';
import { Grant, GrantError, type GrantState } from './oauth.ts';
import { JsonStore } from './store.ts';
import { checkStudio, type StudioCheck } from './studio.ts';
import { connectedPage, connectionsPage, problemPage } from './pages.ts';
import { Auth } from './auth.ts';
import { Coauthor } from './coauthor.ts';
import { APP_CSS, APP_HTML, APP_JS } from './app-page.ts';
import { itemIdFrom } from './blyg.ts';
import type { Provider } from './model.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  version: string;
  blygger: { minStudio: string };
};

const startedAt = new Date();
export const LOCAL_PORT = 8765;

export function health() {
  return {
    name: pkg.name,
    version: pkg.version,
    minStudio: pkg.blygger.minStudio,
    startedAt: startedAt.toISOString(),
  };
}

export type App = {
  config?: Config;
  configError?: string;
  grants: Map<string, Grant>;
  fetch: typeof fetch;
  auth?: Auth;
  coauthor?: Coauthor;
  mode: 'host' | 'local';
};

export function createApp(opts: {
  config?: Config;
  configError?: string;
  dataDir: string;
  fetch?: typeof fetch;
  now?: () => number;
  mode?: 'host' | 'local';
  /** The address the studio redirects back to; defaults to config.agent.host. */
  publicBase?: string;
  folder?: string;
  auth?: Auth;
  providerFor?: (fn: string) => Provider;
}): App {
  const grants = new Map<string, Grant>();
  const f = opts.fetch ?? fetch;
  const mode = opts.mode ?? 'host';
  let coauthor: Coauthor | undefined;
  if (opts.config) {
    const redirectUri = new URL('/oauth/callback', opts.publicBase ?? opts.config.agent.host).href;
    for (const blyg of opts.config.blygs) {
      // A digest that publishes itself is the one thing that asks for owner:publish.
      const extraScopes = (opts.config.digests ?? []).some(d => d.blyg === blyg.name && d.publish) ? ['owner:publish'] : [];
      grants.set(blyg.name, new Grant({ blyg, redirectUri, store: new JsonStore<GrantState>(opts.dataDir, `oauth/${blyg.name}.json`), fetch: f, now: opts.now, extraScopes }));
    }
    if (opts.auth) {
      coauthor = new Coauthor({ config: opts.config, grants, folder: opts.folder ?? '', dataDir: opts.dataDir, mode, fetch: f, providerFor: opts.providerFor, now: opts.now });
    }
  }
  return { config: opts.config, configError: opts.configError, grants, fetch: f, auth: opts.auth, coauthor, mode };
}

const SECURITY = { 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY, ...headers });
  res.end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string, csp = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'") {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp, ...SECURITY });
  res.end(body);
}

function asset(res: ServerResponse, type: string, body: string) {
  res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache', ...SECURITY });
  res.end(body);
}

async function readJson(req: IncomingMessage, limit = 256 * 1024): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'send JSON');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, 'too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return typeof v === 'object' && v ? v : {};
  } catch {
    throw new HttpError(400, 'not JSON');
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const studioFor = (app: App, grant: Grant): Promise<StudioCheck> =>
  checkStudio(grant.blyg.origin, app.fetch).catch(error => ({ ok: false as const, reason: String(error) }));

async function grantStatus(app: App, grant: Grant, probe: boolean) {
  const status = grant.status();
  const studio = await studioFor(app, grant);
  let capabilities: unknown = undefined;
  if (probe && status.status === 'granted') {
    try {
      const token = await grant.accessToken();
      const res = await app.fetch(new URL('capabilities', grant.blyg.api.replace(/\/?$/, '/')), { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
      const body = (await res.json().catch(() => ({}))) as { contractVersion?: string; scopes?: string[] };
      capabilities = { status: res.status, contractVersion: body.contractVersion ?? null, scopes: body.scopes ?? null };
    } catch (error) {
      capabilities = { error: String(error) };
    }
  }
  return { ...status, studio, ...(probe ? { capabilities } : {}) };
}

/** Routes that need a session when the app has its own authentication. */
const GATED = (path: string) => path === '/' || path === '/oauth/start' || path === '/oauth/status' || path.startsWith('/api/');

export function handler(app: App) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const auth = app.auth;
    try {
      if (auth && !auth.hostAllowed(req)) return json(res, 421, { error: 'wrong host' });
      if (method !== 'GET' && method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      if (method === 'POST' && auth && !auth.sameOrigin(req)) return json(res, 403, { error: 'cross-origin request refused' });

      if (path === '/health') return json(res, 200, { ...health(), config: app.configError ? { error: app.configError } : 'ok' });

      // The app shell and its assets carry no data; they load before sign-in.
      if (method === 'GET' && path === '/app') return html(res, 200, APP_HTML, "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      if (method === 'GET' && path === '/app.js') return asset(res, 'text/javascript', APP_JS);
      if (method === 'GET' && path === '/app.css') return asset(res, 'text/css', APP_CSS);

      if (auth && method === 'POST' && path === '/login') {
        const body = await readJson(req, 4096);
        const cookie = auth.login(String(body.password ?? ''));
        return cookie ? json(res, 200, { ok: true }, { 'set-cookie': cookie }) : json(res, 401, { error: 'not signed in' });
      }
      if (auth && method === 'POST' && path === '/session') {
        const body = await readJson(req, 4096);
        const cookie = auth.redeem(String(body.token ?? ''));
        return cookie ? json(res, 200, { ok: true }, { 'set-cookie': cookie }) : json(res, 401, { error: 'that link has been used or is wrong' });
      }
      if (auth && method === 'POST' && path === '/logout') return json(res, 200, { ok: true }, { 'set-cookie': auth.clearCookie() });

      if (auth && path === '/api/state') {
        const signedIn = auth.check(req);
        const base = { mode: app.mode, configured: auth.configured, signedIn, version: pkg.version };
        if (!signedIn || !app.coauthor || !app.config) return json(res, 200, base);
        const blygs = await Promise.all([...app.grants.values()].map(async g => ({ name: g.blyg.name, origin: g.blyg.origin, title: (await studioFor(app, g)).title ?? g.blyg.name, grant: g.status().status })));
        return json(res, 200, { ...base, blygs, current: app.coauthor.current, budget: app.coauthor.budget() });
      }

      if (auth && GATED(path) && !auth.check(req)) {
        if (path === '/' && method === 'GET') {
          res.writeHead(302, { location: '/app', 'cache-control': 'no-store' });
          return void res.end();
        }
        return json(res, 401, { error: auth.configured ? 'sign in first' : 'no password is set for this coauthor (COAUTHOR_PASSWORD_HASH)' });
      }

      if (!app.config) {
        if (path === '/') return html(res, 503, problemPage('Not configured', app.configError ?? 'no configuration'));
        return json(res, 503, { error: app.configError ?? 'no configuration' });
      }

      if (path.startsWith('/api/')) {
        const co = app.coauthor;
        if (!co) return json(res, 404, { error: 'not found' });
        if (method === 'GET' && path === '/api/chat') return json(res, 200, { messages: co.history() });
        if (method === 'POST' && path === '/api/chat') {
          const body = await readJson(req);
          const text = String(body.text ?? '').slice(0, 20000);
          return json(res, 200, { messages: await co.message(text, 'owner') });
        }
        if (method === 'GET' && path === '/api/tickets') return json(res, 200, { tickets: co.queue.all() });
        if (method === 'POST' && path === '/api/tickets') {
          const body = await readJson(req);
          const blyg = String(body.blyg ?? co.current);
          if (!app.grants.has(blyg)) throw new HttpError(400, `no blyg named ${blyg}`);
          if (body.kind === 'copyedit') {
            const itemId = itemIdFrom(String(body.itemId ?? ''));
            if (!itemId) throw new HttpError(400, 'itemId is required');
            const t = co.queue.add(blyg, { kind: 'copyedit', itemId, mode: body.mode === 'auto' ? 'auto' : 'suggest' }, String(body.caller ?? 'owner'));
            void co.worker.tick();
            return json(res, 201, { ticket: t });
          }
          if (body.kind === 'write') {
            const prompt = String(body.prompt ?? '').trim();
            if (!prompt) throw new HttpError(400, 'prompt is required');
            const postKind = body.postKind === 'fragment' || body.postKind === 'thread' ? body.postKind : undefined;
            const t = co.queue.add(blyg, { kind: 'write', prompt, notes: typeof body.notes === 'string' ? body.notes : undefined, postKind }, String(body.caller ?? 'owner'));
            void co.worker.tick();
            return json(res, 201, { ticket: t });
          }
          throw new HttpError(400, 'kind must be copyedit or write');
        }
        const cancel = /^\/api\/tickets\/([\w-]+)\/cancel$/.exec(path);
        if (method === 'POST' && cancel) {
          const t = co.queue.cancel(cancel[1]);
          return t ? json(res, 200, { ticket: t }) : json(res, 404, { error: 'no such ticket' });
        }
        return json(res, 404, { error: 'not found' });
      }

      if (method !== 'GET') return json(res, 405, { error: 'method not allowed' });

      if (path === '/') {
        const views = await Promise.all([...app.grants.values()].map(async g => ({ name: g.blyg.name, origin: g.blyg.origin, status: g.status(), studio: await studioFor(app, g) })));
        return html(res, 200, connectionsPage(views, pkg.version));
      }

      if (path === '/oauth/start') {
        const name = url.searchParams.get('blyg') ?? app.config.blygs[0].name;
        const grant = app.grants.get(name);
        if (!grant) return json(res, 404, { error: `no blyg named ${name}` });
        const studio = await studioFor(app, grant);
        if (!studio.ok) return html(res, 409, problemPage('Studio not supported', studio.reason, { name: grant.blyg.name, origin: grant.blyg.origin, studio }));
        res.writeHead(302, { location: await grant.authorizationUrl(), 'cache-control': 'no-store' });
        return void res.end();
      }

      if (path === '/oauth/callback') {
        const stateParam = url.searchParams.get('state') ?? '';
        const grant = [...app.grants.values()].find(g => g.hasPending(stateParam));
        if (!grant) return html(res, 400, problemPage('Authorization not recognised', 'This link is unknown or has expired. Start again from the connections page.'));
        try {
          const status = await grant.complete(url.searchParams);
          console.log(`grant for ${status.blyg}: ${status.scope.join(' ')}; ends ${status.grantExpires ?? 'unknown'}`);
          return html(res, 200, connectedPage({ name: grant.blyg.name, origin: grant.blyg.origin, studio: await studioFor(app, grant) }, status));
        } catch (error) {
          if (!(error instanceof GrantError)) throw error;
          console.warn(`oauth: ${error.message}`);
          return html(res, 400, problemPage('Authorization failed', error.message, { name: grant.blyg.name, origin: grant.blyg.origin, studio: await studioFor(app, grant) }));
        }
      }

      if (path === '/oauth/status') {
        const probe = url.searchParams.get('probe') === '1';
        return json(res, 200, await Promise.all([...app.grants.values()].map(g => grantStatus(app, g, probe))));
      }

      return json(res, 404, { error: 'not found' });
    } catch (error) {
      if (error instanceof HttpError) return json(res, error.status, { error: error.message });
      if (error instanceof GrantError) {
        console.warn(`oauth: ${error.message}`);
        return path === '/oauth/callback' ? html(res, 400, problemPage('Authorization failed', error.message)) : json(res, 400, { error: error.message });
      }
      console.error('unexpected error', error);
      return json(res, 500, { error: 'internal error' });
    }
  };
}

/** Logs a warning for any grant that has expired or ends within five days. */
export function monitorGrants(app: App, everyMs = 6 * 3600 * 1000) {
  const check = () => {
    for (const grant of app.grants.values()) {
      const status = grant.status();
      if (status.warning) console.warn(`grant warning (${status.blyg}): ${status.warning}`);
    }
  };
  check();
  return setInterval(check, everyMs).unref();
}

/** Where state lives: outside Dropbox and the blyg folder in local mode (design §3.4). */
export function stateDir(mode: 'host' | 'local'): string {
  return mode === 'local'
    ? (process.env.COAUTHOR_STATE ?? join(homedir(), '.local', 'state', 'coauthor'))
    : join(process.env.COAUTHOR_ROOT ?? process.cwd(), 'data');
}

/** Starts the service: the VM's `npm start`, or the local web UI (`coauthor ui`). */
export function serve(mode: 'host' | 'local', folder = process.env.BLYG_FOLDER ?? '') {
  const dataDir = stateDir(mode);
  let config: Config | undefined;
  let configError: string | undefined;
  try {
    config = loadConfig(folder);
  } catch (error) {
    configError = (error as Error).message;
    console.error(`configuration: ${configError}`);
  }
  const port = mode === 'local' ? LOCAL_PORT : Number(process.env.PORT ?? 8000);
  const host = mode === 'local' ? '127.0.0.1' : (process.env.HOST ?? '0.0.0.0');
  const auth = new Auth({ mode, dataDir, port, passwordHash: process.env.COAUTHOR_PASSWORD_HASH, password: process.env.COAUTHOR_PASSWORD });
  if (mode === 'host' && !auth.configured) console.warn('no COAUTHOR_PASSWORD_HASH set: the chat and API refuse every session until one is');
  const app = createApp({ config, configError, dataDir, mode, folder, auth, publicBase: mode === 'local' ? `http://127.0.0.1:${LOCAL_PORT}` : undefined });
  monitorGrants(app);
  app.coauthor?.worker.start();
  // Scheduled digests run in the always-on service only; local mode is driven by the
  // owner's own cron or launchd job (`coauthor run digest --due`).
  if (mode === 'host') app.coauthor?.startScheduler();
  const server = createServer(handler(app)).listen(port, host, () => {
    console.log(`coauthor ${pkg.version} (${mode}) listening on ${host}:${port}`);
    if (mode === 'local') console.log(`open: http://127.0.0.1:${port}/app#t=${auth.startToken}`);
  });
  return { app, server, auth };
}

if (import.meta.main) {
  serve(process.argv.includes('--local') || process.env.COAUTHOR_MODE === 'local' ? 'local' : 'host');
}
