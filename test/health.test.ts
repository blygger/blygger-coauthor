import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp, handler, type App } from '../src/server.ts';
import { checkStudio, compareVersions } from '../src/studio.ts';
import { API, ORIGIN, fakeStudio } from './fake-studio.ts';

async function withServer(app: App, fn: (base: string) => Promise<void>) {
  const server = createServer(handler(app));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

function app(version = '0.78.0', title?: string) {
  const studio = fakeStudio({ now: Date.now, version, title });
  const config = { agent: { host: 'https://agent.example.test' }, blygs: [{ name: 'test', origin: ORIGIN, api: API }], models: {} };
  return { studio, app: createApp({ config, dataDir: mkdtempSync(join(tmpdir(), 'coauthor-app-')), fetch: studio.fetch }) };
}

test('health names the release and its minimum studio', async () => {
  await withServer(app().app, async base => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, 'blygger-coauthor');
    assert.match(body.minStudio, /^\d+\.\d+\.\d+$/);
    assert.equal(body.config, 'ok');
  });
});

test('health still answers when the blyg folder is missing, and other routes say why', async () => {
  const broken = createApp({ configError: 'BLYG_FOLDER is not set', dataDir: mkdtempSync(join(tmpdir(), 'coauthor-app-')) });
  await withServer(broken, async base => {
    assert.equal((await (await fetch(`${base}/health`)).json()).config.error, 'BLYG_FOLDER is not set');
    assert.equal((await fetch(`${base}/oauth/status`)).status, 503);
  });
});

test('/oauth/start redirects to the studio, /oauth/callback completes, /oauth/status probes', async () => {
  const { app: a, studio } = app();
  await withServer(a, async base => {
    const start = await fetch(`${base}/oauth/start`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const location = start.headers.get('location')!;
    assert.ok(location.startsWith('https://blyg.example.test/blyg/studio/auth/oauth2/authorize?'));
    const callback = await fetch(`${base}/oauth/callback?${studio.consent(location)}`);
    assert.equal(callback.status, 200);
    const connected = await callback.text();
    assert.match(connected, /Connected to Test Blyg/);
    assert.match(connected, /blyg\.example\.test\/blyg\//);
    const [status] = await (await fetch(`${base}/oauth/status?probe=1`)).json();
    assert.equal(status.status, 'granted');
    assert.equal(status.studio.ok, true);
    assert.deepEqual(status.capabilities.scopes, ['owner:read', 'owner:draft']);
  });
});

test('a forged callback is refused and its input is not reflected', async () => {
  await withServer(app().app, async base => {
    const res = await fetch(`${base}/oauth/callback?state=%3Cscript%3E&code=x`);
    assert.equal(res.status, 400);
    assert.doesNotMatch(await res.text(), /<script>/);
  });
});

test('an older studio is refused before consent', async () => {
  await withServer(app('0.77.0').app, async base => {
    const res = await fetch(`${base}/oauth/start`, { redirect: 'manual' });
    assert.equal(res.status, 409);
    assert.match(await res.text(), /older than this coauthor release supports/);
  });
});

test('version comparison and the generator check', async () => {
  assert.equal(compareVersions('0.78.0', '0.78.0'), 0);
  assert.equal(compareVersions('0.79.0', '0.78.9'), 1);
  assert.equal(compareVersions('0.9.0', '0.78.0'), -1);
  const other = fakeStudio({ now: Date.now, generator: 'some-other-client/1.0.0' });
  const check = await checkStudio(ORIGIN, other.fetch, '0.78.0');
  assert.equal(check.ok, false);
});

test('the connections page names each blyg and offers the right action', async () => {
  const { app: a, studio } = app();
  await withServer(a, async base => {
    const before = await (await fetch(`${base}/`)).text();
    assert.match(before, /<h2>Test Blyg<\/h2>/);
    assert.match(before, /Not connected/);
    assert.match(before, /href="\/oauth\/start\?blyg=test">Connect</);
    const location = (await fetch(`${base}/oauth/start`, { redirect: 'manual' })).headers.get('location')!;
    await fetch(`${base}/oauth/callback?${studio.consent(location)}`);
    const after = await (await fetch(`${base}/`)).text();
    assert.match(after, /Connected/);
    assert.match(after, />Reconnect</);
  });
});

test('a blyg title from a manifest is escaped on every page', async () => {
  const { app: a } = app('0.78.0', '<img src=x onerror=alert(1)>');
  await withServer(a, async base => {
    const page = await (await fetch(`${base}/`)).text();
    assert.doesNotMatch(page, /<img src=x/);
    assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });
});
