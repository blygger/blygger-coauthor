import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Grant, GrantError, REQUESTED_SCOPES, type GrantState } from '../src/oauth.ts';
import { JsonStore } from '../src/store.ts';
import { API, ORIGIN, fakeStudio } from './fake-studio.ts';

function setup(extra: { grantSeconds?: number } = {}) {
  let clock = Date.parse('2026-12-09T00:00:00Z');
  const now = () => clock;
  const studio = fakeStudio({ now, ...extra });
  const dir = mkdtempSync(join(tmpdir(), 'coauthor-oauth-'));
  const store = new JsonStore<GrantState>(dir, 'oauth/test.json');
  const grant = new Grant({ blyg: { name: 'test', origin: ORIGIN, api: API }, redirectUri: 'https://agent.example.test/oauth/callback', store, fetch: studio.fetch, now });
  return { grant, studio, store, advance: (ms: number) => { clock += ms; } };
}

test('the consent flow grants read and draft with offline access, and records the deadline', async () => {
  const { grant, studio, store } = setup();
  const url = new URL(await grant.authorizationUrl());
  assert.equal(url.searchParams.get('scope'), REQUESTED_SCOPES.join(' '));
  assert.equal(url.searchParams.get('resource'), API);
  const status = await grant.complete(studio.consent(url.href));
  assert.equal(status.status, 'granted');
  assert.deepEqual(status.scope, ['offline_access', 'owner:read', 'owner:draft']);
  assert.equal(status.daysLeft, 30);
  assert.equal(status.warning, null);
  assert.equal(statSync(store.path).mode & 0o777, 0o600);
});

test('the deadline follows the approving session, and a short one warns', async () => {
  const { grant, studio } = setup();
  const status = await grant.complete(studio.consent(await grant.authorizationUrl(), { sessionAgeDays: 27 }));
  assert.equal(status.daysLeft, 3);
  assert.match(status.warning ?? '', /ends in 3 day/);
});

test('a callback state is single use', async () => {
  const { grant, studio } = setup();
  const query = studio.consent(await grant.authorizationUrl());
  await grant.complete(query);
  const before = studio.counts.token;
  await assert.rejects(grant.complete(query), /unknown or expired/);
  assert.equal(studio.counts.token, before, 'a replayed state must not reach the token endpoint');
});

test('an unknown state is refused before any token request', async () => {
  const { grant, studio } = setup();
  await grant.authorizationUrl();
  const before = studio.counts.token;
  await assert.rejects(grant.complete(new URLSearchParams({ code: 'x', state: 'forged' })), /unknown or expired/);
  assert.equal(studio.counts.token, before);
});

test('a grant without draft is refused and nothing is stored', async () => {
  const { grant, studio } = setup();
  await assert.rejects(grant.complete(studio.consent(await grant.authorizationUrl(), { untick: ['owner:draft'] })), /lacks owner:draft/);
  assert.equal(grant.status().status, 'none');
  await assert.rejects(grant.accessToken(), /no grant/);
});

test('a grant without offline access is refused', async () => {
  const { grant, studio } = setup();
  await assert.rejects(grant.complete(studio.consent(await grant.authorizationUrl(), { untick: ['offline_access'] })), /offline access/);
});

test('concurrent callers share one refresh when the access token is stale', async () => {
  const { grant, studio, advance } = setup();
  await grant.complete(studio.consent(await grant.authorizationUrl()));
  const first = await grant.accessToken();
  advance(3600 * 1000);
  const [a, b] = await Promise.all([grant.accessToken(), grant.accessToken()]);
  assert.equal(a, b);
  assert.notEqual(a, first);
  assert.equal(studio.counts.refresh, 1);
});

test('a refresh past the grant deadline marks the grant expired', async () => {
  const { grant, studio, advance } = setup({ grantSeconds: 2 * 3600 });
  await grant.complete(studio.consent(await grant.authorizationUrl()));
  advance(3 * 3600 * 1000);
  await assert.rejects(grant.accessToken(), /invalid_grant/);
  const status = grant.status();
  assert.equal(status.status, 'expired');
  assert.match(status.warning ?? '', /expired or was revoked/);
});

test('the client registers once and reuses its registration', async () => {
  const { grant, studio } = setup();
  await grant.authorizationUrl();
  await grant.authorizationUrl();
  assert.equal(studio.counts.register, 1);
});
