import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseBlyg, loadConfig, venue, type Config } from '../src/config.ts';

function folderWith(config: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'coauthor-config-'));
  writeFileSync(join(dir, 'coauthor.json'), JSON.stringify(config));
  return dir;
}
const blyg = (name: string, extra = {}) => ({ name, origin: `https://${name}.example.test/`, api: `https://${name}.example.test/api`, ...extra });
const base = { agent: { host: 'https://agent.example.test' }, models: {} };

test('each blyg is a venue with its own folder, and the voice defaults to the author', () => {
  const config = loadConfig(folderWith({ ...base, blygs: [blyg('one'), blyg('two', { folder: 'venues/two', voice: 'voice/other.md' })] }));
  assert.deepEqual(venue(config.blygs[0]), { folder: 'blygs/one', house: 'blygs/one/house.md', examples: 'blygs/one/examples', voice: ['voice/voice.md'], byline: 'owner' });
  assert.equal(venue(config.blygs[1]).house, 'venues/two/house.md');
  assert.deepEqual(venue(config.blygs[1]).voice, ['voice/other.md']);
});

test('a job must name its blyg once there is more than one', () => {
  const one = { ...base, blygs: [blyg('one')] } as Config;
  const two = { ...base, blygs: [blyg('one'), blyg('two')] } as Config;
  assert.equal(chooseBlyg(one).name, 'one');
  assert.throws(() => chooseBlyg(two), /writes for 2 blygs; name one \(one, two\)/);
  assert.equal(chooseBlyg(two, 'two').name, 'two');
  assert.throws(() => chooseBlyg(two, 'three'), /no blyg named three/);
});

test('configurations that would cross venues or escape the folder are refused', () => {
  assert.throws(() => loadConfig(folderWith({ ...base, blygs: [blyg('one'), blyg('one')] })), /listed twice/);
  assert.throws(() => loadConfig(folderWith({ ...base, blygs: [blyg('one', { folder: '../elsewhere' })] })), /inside the blyg folder/);
  assert.throws(() => loadConfig(folderWith({ ...base, blygs: [blyg('one', { voice: '/etc/passwd' })] })), /inside the blyg folder/);
  assert.throws(() => loadConfig(folderWith({ ...base, blygs: [blyg('One Blyg')] })), /lowercase/);
  assert.throws(() => loadConfig(folderWith({ ...base, blygs: [blyg('one', { byline: 'agent' })] })), /needs multi-author/);
});
