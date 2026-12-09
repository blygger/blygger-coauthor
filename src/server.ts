// The coauthor service.
// C0: health. C1: the OAuth grant per blyg — /oauth/start, /oauth/callback, /oauth/status
// and an expiry monitor that writes to the journal (the notifier until Telegram exists).
// The job queue, REST, MCP and the studio client arrive in C2–C4 (docs/design.md §12).
//
// Every route sits behind the host's own gate (exe.dev's login). Caller tokens, the app's
// own authentication, arrive with the job API in C2. The OAuth routes need none: /start
// only redirects to the owner's studio, which demands the owner's session, and /callback
// does nothing without a pending single-use state and its PKCE verifier.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, type Config } from './config.ts';
import { Grant, GrantError, type GrantState } from './oauth.ts';
import { JsonStore } from './store.ts';
import { checkStudio, type StudioCheck } from './studio.ts';
import { connectedPage, connectionsPage, problemPage } from './pages.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  version: string;
  blygger: { minStudio: string };
};

const startedAt = new Date();

export function health() {
  return {
    name: pkg.name,
    version: pkg.version,
    minStudio: pkg.blygger.minStudio,
    startedAt: startedAt.toISOString(),
  };
}

export type App = { config?: Config; configError?: string; grants: Map<string, Grant>; fetch: typeof fetch };

export function createApp(opts: { config?: Config; configError?: string; dataDir: string; fetch?: typeof fetch; now?: () => number }): App {
  const grants = new Map<string, Grant>();
  const f = opts.fetch ?? fetch;
  if (opts.config) {
    const redirectUri = new URL('/oauth/callback', opts.config.agent.host).href;
    for (const blyg of opts.config.blygs) {
      grants.set(blyg.name, new Grant({ blyg, redirectUri, store: new JsonStore<GrantState>(opts.dataDir, `oauth/${blyg.name}.json`), fetch: f, now: opts.now }));
    }
  }
  return { config: opts.config, configError: opts.configError, grants, fetch: f };
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });
  res.end(body);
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

export function handler(app: App) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    try {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      if (path === '/health') return json(res, 200, { ...health(), config: app.configError ? { error: app.configError } : 'ok' });
      if (!app.config) {
        if (path === '/') return html(res, 503, problemPage('Not configured', app.configError ?? 'no configuration'));
        return json(res, 503, { error: app.configError ?? 'no configuration' });
      }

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

if (import.meta.main) {
  const root = process.env.COAUTHOR_ROOT ?? process.cwd();
  let config: Config | undefined;
  let configError: string | undefined;
  try {
    config = loadConfig();
  } catch (error) {
    configError = (error as Error).message;
    console.error(`configuration: ${configError}`);
  }
  const app = createApp({ config, configError, dataDir: join(root, 'data') });
  monitorGrants(app);
  const port = Number(process.env.PORT ?? 8000);
  const host = process.env.HOST ?? '0.0.0.0';
  createServer(handler(app)).listen(port, host, () => {
    console.log(`coauthor ${pkg.version} listening on ${host}:${port}`);
  });
}
