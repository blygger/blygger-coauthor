// The coauthor service. C0: a health endpoint only, so the host, the systemd unit and
// the exe.dev proxy can be proven before any job code exists. The job queue, REST, MCP
// and the studio client arrive in C1–C4 (docs/design.md §12).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';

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

export function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(health()));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8000);
  const host = process.env.HOST ?? '0.0.0.0';
  createServer(handle).listen(port, host, () => {
    console.log(`coauthor ${pkg.version} listening on ${host}:${port}`);
  });
}
