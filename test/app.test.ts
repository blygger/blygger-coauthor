import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Auth, hashPassword } from '../src/auth.ts';
import { createApp, handler, type App } from '../src/server.ts';
import { FakeProvider } from '../src/model.ts';
import { CONFIG, folderWith } from './helpers.ts';
import { fakeStudio } from './fake-studio.ts';

async function serve(make: (port: number) => App, fn: (base: string, app: App) => Promise<void>) {
  // Listen first so local mode's Host check knows the port.
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const app = make(port);
  server.on('request', handler(app));
  try {
    await fn(`http://127.0.0.1:${port}`, app);
  } finally {
    app.coauthor?.worker.stop();
    server.close();
  }
}

function build(mode: 'host' | 'local', port: number, answers: unknown[] = []) {
  const dataDir = mkdtempSync(join(tmpdir(), 'coauthor-app-'));
  const studio = fakeStudio({ now: Date.now });
  const auth = new Auth({ mode, dataDir, port, passwordHash: mode === 'host' ? hashPassword('correct horse') : undefined });
  const provider = new FakeProvider('claude-sonnet-5-5', answers);
  const app = createApp({ config: CONFIG, dataDir, fetch: studio.fetch, mode, auth, folder: folderWith({ 'voice/voice.md': '<!-- placeholder -->' }), providerFor: () => provider, publicBase: `http://127.0.0.1:${port}` });
  return { app, studio, auth, provider };
}

const post = (base: string, path: string, body: unknown, cookie = '') =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];

test('host mode: the app needs the password; the shell loads without it', async () => {
  let built!: ReturnType<typeof build>;
  await serve(p => (built = build('host', p)).app, async base => {
    assert.equal((await fetch(`${base}/app`)).status, 200);
    assert.match((await fetch(`${base}/app`)).headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.equal((await fetch(`${base}/api/tickets`)).status, 401);
    assert.equal((await fetch(`${base}/`, { redirect: 'manual' })).status, 302);
    assert.equal((await post(base, '/login', { password: 'wrong' })).status, 401);
    const ok = await post(base, '/login', { password: 'correct horse' });
    assert.equal(ok.status, 200);
    const cookie = cookieOf(ok);
    assert.match(ok.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Lax; .*Secure/);
    const state = await (await fetch(`${base}/api/state`, { headers: { cookie } })).json();
    assert.equal(state.signedIn, true);
    assert.equal(state.current, 'test');
    assert.equal((await fetch(`${base}/api/tickets`, { headers: { cookie } })).status, 200);
  });
});

test('a cross-origin POST is refused even with a session', async () => {
  await serve(p => build('host', p).app, async base => {
    const cookie = cookieOf(await post(base, '/login', { password: 'correct horse' }));
    const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie }, body: '{"text":"/help"}' });
    assert.equal(res.status, 403);
  });
});

test('local mode: the one-time token signs in once; a foreign Host header is refused', async () => {
  let built!: ReturnType<typeof build>;
  await serve(p => (built = build('local', p)).app, async base => {
    const token = built.auth.startToken!;
    const first = await post(base, '/session', { token });
    assert.equal(first.status, 200);
    assert.equal((await post(base, '/session', { token })).status, 401);
    const cookie = cookieOf(first);
    assert.equal((await fetch(`${base}/api/tickets`, { headers: { cookie } })).status, 200);
    // fetch will not send a forged Host header; a raw request will, as a rebinding page would.
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(base);
      request({ host: u.hostname, port: u.port, path: '/api/tickets', headers: { cookie, host: 'evil.example:80' } }, res => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject).end();
    });
    assert.equal(status, 421);
  });
});

test('chat: /write makes a ticket, the worker runs it, and a draft appears in the studio', async () => {
  let built!: ReturnType<typeof build>;
  await serve(p => (built = build('host', p, [{ kind: 'fragment', contentMd: 'Small tools win.', questions: [], summary: 'One fragment.' }])).app, async (base, app) => {
    const cookie = cookieOf(await post(base, '/login', { password: 'correct horse' }));
    // The grant: consent through the app's own routes.
    const start = await fetch(`${base}/oauth/start`, { redirect: 'manual', headers: { cookie } });
    await fetch(`${base}/oauth/callback?${built.studio.consent(start.headers.get('location')!)}`);

    const res = await post(base, '/api/chat', { text: '/write why small tools win\nnotes: from a talk' }, cookie);
    const { messages } = await res.json();
    assert.match(messages.at(-1).text, /^Queued t-[0-9a-f]{8}: Write: why small tools win on test\.$/);
    for (let i = 0; i < 50 && app.coauthor!.queue.all()[0].status !== 'done'; i++) await new Promise(r => setTimeout(r, 20));
    const [ticket] = (await (await fetch(`${base}/api/tickets`, { headers: { cookie } })).json()).tickets;
    assert.equal(ticket.status, 'done', ticket.error);
    assert.equal(ticket.input.notes, 'notes: from a talk');
    const draft = built.studio.items.get(ticket.result.itemId)!;
    assert.equal(draft.contentMd, '[TK]impyrt claude-sonnet-5-5=Small tools win.[/TK]');
    assert.ok(ticket.log.some((l: { text: string }) => /default voice/.test(l.text)));
    const chat = (await (await fetch(`${base}/api/chat`, { headers: { cookie } })).json()).messages;
    assert.match(chat.at(-1).text, /Draft: https:\/\/blyg\.example\.test\/blyg\/studio\/edit\//);
    assert.match(chat.at(-1).text, /Nothing was published/);
  });
});

test('a ticket on a studio older than minStudio is refused before any model call', async () => {
  await serve(p => {
    const dataDir = mkdtempSync(join(tmpdir(), 'coauthor-app-'));
    const studio = fakeStudio({ now: Date.now, version: '0.70.0' });
    const auth = new Auth({ mode: 'host', dataDir, port: p, passwordHash: hashPassword('pw') });
    const provider = new FakeProvider('claude-sonnet-5-5', []);
    return createApp({ config: CONFIG, dataDir, fetch: studio.fetch, mode: 'host', auth, folder: folderWith({}), providerFor: () => provider });
  }, async (base, app) => {
    const cookie = cookieOf(await post(base, '/login', { password: 'pw' }));
    await post(base, '/api/tickets', { kind: 'write', prompt: 'anything' }, cookie);
    for (let i = 0; i < 50 && ['queued', 'running'].includes(app.coauthor!.queue.all()[0].status); i++) await new Promise(r => setTimeout(r, 20));
    const [t] = app.coauthor!.queue.all();
    assert.equal(t.status, 'failed');
    assert.match(t.error ?? '', /older than this coauthor release supports/);
  });
});

test('chat: /help answers without a model call; a ticket with no grant fails with a reason', async () => {
  let built!: ReturnType<typeof build>;
  await serve(p => (built = build('host', p, [])).app, async (base, app) => {
    const cookie = cookieOf(await post(base, '/login', { password: 'correct horse' }));
    const help = (await (await post(base, '/api/chat', { text: '/help' }, cookie)).json()).messages;
    assert.match(help[0].text, /\/copyedit <item id or URL>/);
    await post(base, '/api/chat', { text: '/copyedit https://blyg.example.test/blyg/t/0001xxxxxxxxxxxxxxxxxxxxxx/' }, cookie);
    for (let i = 0; i < 50 && app.coauthor!.queue.all()[0].status === 'queued'; i++) await new Promise(r => setTimeout(r, 20));
    await new Promise(r => setTimeout(r, 50));
    const [t] = app.coauthor!.queue.all();
    assert.equal(t.input.kind, 'copyedit');
    assert.equal(t.status, 'failed');
    assert.match(t.error ?? '', /no grant/);
    assert.equal(built.provider.calls.length, 0);
  });
});
