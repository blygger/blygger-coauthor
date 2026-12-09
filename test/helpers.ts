// Shared set-up: a fake studio with a live grant, a blyg folder on disk, and a client.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Grant, type GrantState } from '../src/oauth.ts';
import { JsonStore } from '../src/store.ts';
import { BlygClient } from '../src/blyg.ts';
import type { Config } from '../src/config.ts';
import { API, ORIGIN, fakeStudio } from './fake-studio.ts';

export const BLYG = { name: 'test', origin: ORIGIN, api: API };

export function folderWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'coauthor-folder-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

export const CONFIG: Config = {
  agent: { host: 'https://agent.example.test' },
  blygs: [BLYG],
  models: { write: { provider: 'anthropic', model: 'claude-sonnet-5-5', key: 'TEST_KEY' } },
  budget: { dailyUsd: 1 },
};

/** A fake studio and a grant that has completed the consent flow. */
export async function granted(dataDir = mkdtempSync(join(tmpdir(), 'coauthor-data-'))) {
  const studio = fakeStudio({ now: Date.now });
  const grant = new Grant({ blyg: BLYG, redirectUri: 'https://agent.example.test/oauth/callback', store: new JsonStore<GrantState>(dataDir, 'oauth/test.json'), fetch: studio.fetch });
  await grant.complete(studio.consent(await grant.authorizationUrl()));
  const client = new BlygClient(BLYG, () => grant.accessToken(), studio.fetch);
  return { studio, grant, client, dataDir };
}
