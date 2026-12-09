import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handle } from '../src/server.ts';

async function withServer(fn: (base: string) => Promise<void>) {
  const server = createServer(handle);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

test('health names the release and its minimum studio', async () => {
  await withServer(async base => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.name, 'blygger-coauthor');
    assert.match(body.version, /^\d+\.\d+\.\d+$/);
    assert.match(body.minStudio, /^\d+\.\d+\.\d+$/);
  });
});

test('unknown paths are 404', async () => {
  await withServer(async base => {
    const res = await fetch(`${base}/jobs`);
    assert.equal(res.status, 404);
  });
});
