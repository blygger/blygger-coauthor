import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherFacts, itemTitle, loadHouse, loadVoice, meaningful, systemPrompt, voiceSection } from '../src/context.ts';
import { BLYG, folderWith, granted } from './helpers.ts';

test('a placeholder voice file (only an HTML comment) counts as no voice', () => {
  const folder = folderWith({ 'voice/voice.md': '<!-- Venkat fills this in. -->\n' });
  assert.deepEqual(loadVoice(folder, BLYG), []);
  assert.match(voiceSection([]), /default voice/);
  assert.equal(meaningful('<!-- a -->\nreal text <!-- b -->'), 'real text');
});

test('voice may be several files, read in order, skipping missing and empty ones', () => {
  const folder = folderWith({ 'voice/voice.md': 'Short sentences.', 'voice/soul.md': 'Curious, wry.', 'voice/empty.md': '<!-- -->' });
  const voice = loadVoice(folder, { ...BLYG, voice: ['voice/voice.md', 'voice/missing.md', 'voice/empty.md', 'voice/soul.md'] });
  assert.deepEqual(voice.map(v => v.path), ['voice/voice.md', 'voice/soul.md']);
  assert.match(voiceSection(voice), /<voice_file path="voice\/soul.md">\nCurious, wry./);
});

test('house style comes from the venue folder', () => {
  const folder = folderWith({ 'blygs/test/house.md': 'Use *blyg*, one g.' });
  assert.equal(loadHouse(folder, BLYG), 'Use *blyg*, one g.');
  assert.equal(loadHouse(folderWith({}), BLYG), '');
});

test('item titles: the leading heading, else the opening words without grammar', () => {
  assert.equal(itemTitle('# On protocols\n\nBody'), 'On protocols');
  assert.equal(itemTitle('/* note */ A plain [[0001xxxxxxxxxxxxxxxxxxxxxx]] fragment'), 'A plain fragment');
});

test('facts come from the manifest, the capabilities and the recent items', async () => {
  const { studio, client } = await granted();
  studio.seed({ contentMd: '# First post\n\nHello.' });
  const f = await gatherFacts(client);
  assert.equal(f.title, 'Test Blyg');
  assert.equal(f.studio, '0.78.0');
  assert.deepEqual(f.scopes, ['owner:read', 'owner:draft']);
  assert.ok(f.operations.includes('createItem'));
  assert.equal(f.recent[0].title, 'First post');
});

test('the system prompt carries the rules, the syntax, the blyg and the job, in that order', async () => {
  const { studio, client } = await granted();
  const item = studio.seed({ contentMd: '# First post\n\nHello.' });
  const facts = await gatherFacts(client);
  const prompt = systemPrompt({ facts, voice: [], house: '', job: 'copyedit' });
  const at = (s: string) => prompt.indexOf(s);
  assert.ok(at('# How coauthor works on a blyg') === 0);
  assert.ok(at('# Blygger authoring syntax') > 0);
  assert.ok(at('Title: Test Blyg') > at('# Blygger authoring syntax'));
  assert.ok(at(`- ${item.id} (thread): First post`) > 0);
  assert.ok(at('# Job: copyedit a whole post') > at('# Recent published items'));
  assert.match(prompt, /default voice/);
  assert.match(prompt, /cannot publish/);
});
