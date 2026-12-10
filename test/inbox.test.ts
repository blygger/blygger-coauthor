import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherFacts } from '../src/context.ts';
import { JobError, type JobContext } from '../src/jobs.ts';
import { listInbox, localRefs, numbersIn, polishProblems, relatedItems, runInbox } from '../src/inbox.ts';
import { FakeProvider } from '../src/model.ts';
import { folderWith, granted } from './helpers.ts';

const DRAFT = [
  '# Lab notebook: a lidar',
  '',
  '/* coauthor: rough draft by the lab agent */',
  '',
  'The lidar spun for about 1.5 s at 5.00 V and stoped.',
  '',
  '![The bench](media/bench.jpg)',
  '',
  'Video: [spin-up](media/spin.mp4)',
  '',
  'It read 4.73 V at the rails.',
].join('\n');

const PNG = '\x89PNG\r\n\x1a\nfake';

async function setup(answer: unknown, files: Record<string, string> = {}) {
  const g = await granted();
  const lidar = g.studio.seed({ status: 'public', version: 1, contentMd: 'My first lidar experiment, wiring the LD06.' });
  g.studio.seed({ status: 'public', version: 1, contentMd: 'Something about gardens.' });
  const folder = folderWith({ 'inbox/2026-12-09_lidar/post.md': DRAFT, 'inbox/2026-12-09_lidar/brief.md': 'Keep the numbers.', 'inbox/2026-12-09_lidar/media/bench.jpg': PNG, ...files });
  const box = { answer };
  const provider = new FakeProvider('claude-sonnet-5-5', [() => box.answer]);
  const log: string[] = [];
  const ctx: JobContext & { folder: string } = { client: g.client, facts: await gatherFacts(g.client), voice: [], house: '', provider, log: s => log.push(s), folder };
  return { ...g, ctx, provider, log, lidar, folder, box };
}

const polished = (lidarId: string) => DRAFT.replace('and stoped.', 'and stopped; see [[' + lidarId + ' | the first lidar post]].');

test('numbers, media references and comments are what a polish must keep', () => {
  assert.deepEqual(numbersIn('1.5 s at 5.00 V /* 99 */ and 2,735 packets'), ['1.5', '2,735', '5.00']);
  assert.deepEqual(localRefs(DRAFT), ['media/bench.jpg', 'media/spin.mp4']);
  assert.deepEqual(polishProblems(DRAFT, DRAFT), []);
  assert.match(polishProblems(DRAFT, DRAFT.replace('4.73', '4.7'))[0], /numbers changed or dropped: 4\.73/);
  assert.match(polishProblems(DRAFT, DRAFT.replace('(media/bench.jpg)', '(bench.jpg)'))[0], /media references/);
  assert.match(polishProblems(DRAFT, DRAFT.replace(/\/\*[^*]*\*\//, ''))[0], /comment/);
});

test('related items: the instructions\' content words find the earlier post', async () => {
  const calls: string[] = [];
  const hits = await relatedItems(async q => { calls.push(q); return q === 'lidar' ? [{ id: 'a'.repeat(26), label: 'lidar post', excerpt: '', kind: 'fragment', source: 'mine', updated: '' }] : []; }, 'Copyedit, polish and post, and link to previous post on lidar', 'Lab notebook');
  assert.ok(calls.includes('lidar'));
  assert.ok(!calls.includes('previous') && !calls.includes('copyedit'));
  assert.equal(hits.length, 1);
});

test('inbox: one draft, images uploaded and placed, video left out with a note, all disclosed', async () => {
  const { ctx, studio, provider, lidar, folder, box } = await setup(null);
  box.answer = ({ kind: 'thread', contentMd: polished(lidar.id), links: [lidar.id], questions: [], summary: 'Fixed a typo; linked the first lidar post.' });
  assert.deepEqual(listInbox(folder), ['2026-12-09_lidar']);
  const r = await runInbox(ctx, { name: '2026-12-09_lidar', instructions: 'Copyedit, polish and post, and link to previous post on lidar' });
  // The prompt carried the draft, the brief and the related lidar post.
  const prompt = provider.calls[0].prompt;
  assert.match(prompt, /Keep the numbers\./);
  assert.ok(prompt.includes(lidar.id));
  assert.equal(studio.uploads.length, 1);
  assert.equal(studio.uploads[0].name, 'bench.jpg');
  assert.equal(studio.uploads[0].alt, 'The bench');
  const item = studio.items.get(r.itemId)!;
  assert.equal(item.status, 'draft');
  assert.equal(item.kind, 'thread');
  const md = item.contentMd;
  assert.match(md, /\[TK\]impyrt=# Lab notebook/);
  assert.equal(md.match(/\[TK\]/g)!.length, 1);
  assert.ok(md.includes(`![The bench](https://`), 'image points at the uploaded media');
  assert.ok(!md.includes('media/spin.mp4') || /\/\* coauthor: left out media\/spin\.mp4/.test(md));
  assert.ok(!md.includes('[spin-up]'), 'the video link line is gone');
  assert.ok(md.includes(`[[${lidar.id} | the first lidar post]]`));
  // Comments sit above the generated span, never inside it.
  const inside = md.slice(md.indexOf('[TK]'));
  assert.ok(!/\/\*/.test(inside));
  assert.ok(md.indexOf('/* coauthor: rough draft by the lab agent */') < md.indexOf('[TK]'));
  assert.ok(r.questions!.some(q => /left out media\/spin\.mp4/.test(q)));
});

test('inbox: a polish that changes a number writes nothing', async () => {
  const { ctx, studio, box } = await setup(null);
  box.answer = ({ kind: 'thread', contentMd: DRAFT.replace('4.73', '4.7'), links: [], questions: [], summary: '' });
  await assert.rejects(runInbox(ctx, { name: '2026-12-09_lidar', instructions: 'polish' }), (e: unknown) => e instanceof JobError && /4\.73/.test(e.message));
  assert.equal(studio.writes.length, 0);
});

test('inbox: a link to an id not on the blyg is dropped; a bad entry name is refused', async () => {
  const { ctx, studio, box } = await setup(null);
  box.answer = ({ kind: 'thread', contentMd: DRAFT.replace('and stoped.', 'and stopped ([[zzzzzzzzzzzzzzzzzzzzzzzzzz | before]]).'), links: [], questions: [], summary: '' });
  const r = await runInbox(ctx, { name: '2026-12-09_lidar', instructions: 'polish' });
  assert.ok(!studio.items.get(r.itemId)!.contentMd.includes('zzzz'));
  await assert.rejects(runInbox(ctx, { name: '../secrets', instructions: 'x' }), JobError);
  await assert.rejects(runInbox(ctx, { name: 'nope', instructions: 'x' }), /inbox has: 2026-12-09_lidar/);
});
