import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatherFacts } from '../src/context.ts';
import { JobError, keepKnownLinks, protectedTokens, runCopyedit, runWrite, structureProblems, type JobContext } from '../src/jobs.ts';
import { CostBreaker, FakeProvider, ModelError, metered } from '../src/model.ts';
import { JsonStore } from '../src/store.ts';
import { granted } from './helpers.ts';

async function ctxWith(answers: unknown[]) {
  const g = await granted();
  const provider = new FakeProvider('claude-sonnet-5-5', answers);
  const log: string[] = [];
  const ctx: JobContext = { client: g.client, facts: await gatherFacts(g.client), voice: [], house: '', provider, log: s => log.push(s) };
  return { ...g, ctx, provider, log };
}

const POST = '# On tools\n\nThis are a sentence with a error.\n\n![[0009xxxxxxxxxxxxxxxxxxxxxx]]\n\nA link to [[0008xxxxxxxxxxxxxxxxxxxxxx]] and `code`.\n\n/* note to self */\n';

test('protected tokens: directives, links, scopes, comments, code', () => {
  const tokens = protectedTokens(POST);
  assert.ok(tokens.includes('![[0009xxxxxxxxxxxxxxxxxxxxxx]]'));
  assert.ok(tokens.includes('[[0008xxxxxxxxxxxxxxxxxxxxxx]]'));
  assert.ok(tokens.includes('/* note to self */'));
  assert.ok(tokens.includes('`code`'));
});

test('structure: a removed directive or a foreign addition is a problem; our own additions are not', () => {
  const lost = POST.replace('![[0009xxxxxxxxxxxxxxxxxxxxxx]]\n\n', '');
  assert.match(structureProblems(POST, lost, { comments: true })[0], /removed or changed: !\[\[0009/);
  const suggested = POST.replace('a error.', 'an error. /* coauthor: suggest "This sentence has an error." */');
  assert.deepEqual(structureProblems(POST, suggested, { comments: true }), []);
  assert.equal(structureProblems(POST, suggested, { comments: false }).length, 1);
  const auto = POST.replace('This are a sentence with a error.', '[TK]impyrt claude-sonnet-5-5=This sentence has an error.[/TK]');
  assert.deepEqual(structureProblems(POST, auto, { comments: false, impyrtModel: 'claude-sonnet-5-5' }), []);
  assert.equal(structureProblems(POST, auto, { comments: false, impyrtModel: 'other-model' }).length, 1);
});

test('links to unknown ids become their label; known ids and tangles stay', () => {
  const md = 'See [[0001xxxxxxxxxxxxxxxxxxxxxx]] and [[zzzzzzzzzzzzzzzzzzzzzzzzzz | that post]], and [[+ a new idea]].';
  const out = keepKnownLinks(md, new Set(['0001xxxxxxxxxxxxxxxxxxxxxx']));
  assert.equal(out.text, 'See [[0001xxxxxxxxxxxxxxxxxxxxxx]] and that post, and [[+ a new idea]].');
  assert.deepEqual(out.dropped, ['zzzzzzzzzzzzzzzzzzzzzzzzzz']);
});

test('copyedit (suggest) writes the working copy conditionally, never publishes', async () => {
  const fixed = POST.replace('This are a sentence with a error.', 'This is a sentence with an error. /* coauthor: suggest "This sentence has an error." (tighter) */');
  const { ctx, studio, provider } = await ctxWith([{ contentMd: fixed, corrections: ['are → is', 'a error → an error'], suggestions: ['tighter first sentence'], summary: 'Two grammar fixes and one suggestion.' }]);
  const item = studio.seed({ contentMd: POST });
  const r = await runCopyedit(ctx, { itemId: item.id, mode: 'suggest' });
  assert.equal(r.changed, true);
  assert.equal(r.revision, item.revision);
  assert.equal(studio.items.get(item.id)!.contentMd, fixed);
  assert.equal(studio.writes.length, 1);
  assert.equal(studio.writes[0].method, 'PATCH');
  assert.match(provider.calls[0].system, /# Job: copyedit a whole post/);
  assert.match(provider.calls[0].prompt, /Mode: suggest/);
});

test('copyedit refuses when the owner has unpublished changes, and when structure would be lost', async () => {
  const a = await ctxWith([]);
  const dirty = a.studio.seed({ contentMd: POST, dirty: true });
  await assert.rejects(runCopyedit(a.ctx, { itemId: dirty.id, mode: 'suggest' }), /unpublished changes/);

  const b = await ctxWith([{ contentMd: POST.replace('![[0009xxxxxxxxxxxxxxxxxxxxxx]]', ''), corrections: [], suggestions: [], summary: '' }]);
  const item = b.studio.seed({ contentMd: POST });
  await assert.rejects(runCopyedit(b.ctx, { itemId: item.id, mode: 'suggest' }), /structure/);
  assert.equal(b.studio.writes.length, 0);
});

test('copyedit leaves an already-clean post untouched', async () => {
  const { ctx, studio } = await ctxWith([{ contentMd: POST, corrections: [], suggestions: [], summary: 'Nothing to change.' }]);
  const item = studio.seed({ contentMd: POST });
  const r = await runCopyedit(ctx, { itemId: item.id, mode: 'auto' });
  assert.equal(r.changed, false);
  assert.equal(studio.writes.length, 0);
});

test('copyedit loses a race safely: a revision conflict writes nothing', async () => {
  const { ctx, studio } = await ctxWith([(req: { prompt: string }) => {
    // The owner edits while the model is thinking.
    const item = [...studio.items.values()][0];
    item.revision += 1;
    return { contentMd: POST.replace('a error', 'an error'), corrections: ['a → an'], suggestions: [], summary: '' };
  }]);
  const item = studio.seed({ contentMd: POST });
  await assert.rejects(runCopyedit(ctx, { itemId: item.id, mode: 'suggest' }), /changed while coauthor was working/);
  assert.equal(studio.items.get(item.id)!.contentMd, POST);
});

test('write creates one draft: questions as comments, the body as one impyrt span naming the model', async () => {
  const { ctx, studio } = await ctxWith([{ kind: 'thread', contentMd: '# Small tools\n\nSmall tools win. See [[zzzzzzzzzzzzzzzzzzzzzzzzzz | old post]].', questions: ['Is 2019 the right year?'], summary: 'A short thread.' }]);
  const r = await runWrite(ctx, { prompt: 'why small tools win', notes: 'from a talk' });
  const draft = studio.items.get(r.itemId)!;
  assert.equal(draft.status, 'draft');
  assert.equal(draft.kind, 'thread');
  assert.equal(draft.contentMd, '/* coauthor: Is 2019 the right year? */\n\n[TK]impyrt claude-sonnet-5-5=# Small tools\n\nSmall tools win. See old post.[/TK]');
  assert.equal(studio.writes.filter(w => w.method === 'POST').length, 1);
});

test('write strips a wrapper prefix the model wrote itself, so the disclosure appears once', async () => {
  const { ctx, studio } = await ctxWith([{ kind: 'fragment', contentMd: 'impyrt claude-sonnet-5-5=Hand-kept lists are honest.', questions: [], summary: '' }]);
  const r = await runWrite(ctx, { prompt: 'reading lists' });
  assert.equal(studio.items.get(r.itemId)!.contentMd, '[TK]impyrt claude-sonnet-5-5=Hand-kept lists are honest.[/TK]');
});

test('write turns an over-long fragment into a thread', async () => {
  const { ctx, studio } = await ctxWith([{ kind: 'fragment', contentMd: 'x'.repeat(1200), questions: [], summary: '' }]);
  const r = await runWrite(ctx, { prompt: 'something' });
  assert.equal(studio.items.get(r.itemId)!.kind, 'thread');
});

test('the circuit breaker refuses once the day is spent, and resumes the next day', async () => {
  let clock = Date.parse('2026-12-09T10:00:00Z');
  const breaker = new CostBreaker(new JsonStore(mkdtempSync(join(tmpdir(), 'coauthor-cost-')), 'costs.json'), 0.01, () => clock);
  const p = metered(new FakeProvider('claude-sonnet-5-5', ['a', 'b', 'c']), breaker);
  await p.complete({ system: 's', prompt: 'p' }); // 1000 in, 500 out at $2/$10 = $0.007
  await p.complete({ system: 's', prompt: 'p' }); // now $0.014, over the cap
  await assert.rejects(p.complete({ system: 's', prompt: 'p' }), (e: unknown) => e instanceof ModelError && /budget/.test((e as Error).message));
  clock += 86400_000;
  await p.complete({ system: 's', prompt: 'p' });
});
