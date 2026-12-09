// Live model tests: real Sonnet calls against the fake studio. They spend money (a few
// cents a run), so they run only with COAUTHOR_LIVE=1 and a key in ANTHROPIC_API_KEY:
//   COAUTHOR_LIVE=1 ANTHROPIC_API_KEY=… npm run test:live
// The assertions check what the code guarantees (structure, disclosure, one write), not
// the prose, which varies from run to run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherFacts } from '../src/context.ts';
import { protectedTokens, runCopyedit, runWrite, type JobContext } from '../src/jobs.ts';
import { AnthropicProvider } from '../src/model.ts';
import { granted } from './helpers.ts';

const live = process.env.COAUTHOR_LIVE === '1' && Boolean(process.env.ANTHROPIC_API_KEY);
const MODEL = 'claude-sonnet-5-5';

async function context() {
  const g = await granted();
  const provider = new AnthropicProvider(MODEL, process.env.ANTHROPIC_API_KEY!);
  const log: string[] = [];
  const ctx: JobContext = { client: g.client, facts: await gatherFacts(g.client), voice: [], house: 'Spell it *blyg*, with one g.', provider, log: s => log.push(s) };
  return { ...g, ctx, log };
}

const POST = [
  '# Why small tools wins',
  '',
  'Their are three reason small tools keep winning. First, they is easy to understand.',
  'Second they compose; a small tool can be combined with an other small tool.',
  '',
  '![[0009xxxxxxxxxxxxxxxxxxxxxx]]',
  '',
  'Third, as I argued in [[0008xxxxxxxxxxxxxxxxxxxxxx]], they fail in small, legible ways. /* check this claim */',
  '',
].join('\n');

test('live: copyedit (suggest) fixes the grammar and keeps every directive, link and comment', { skip: !live, timeout: 180_000 }, async () => {
  const { ctx, studio } = await context();
  const item = studio.seed({ contentMd: POST });
  const r = await runCopyedit(ctx, { itemId: item.id, mode: 'suggest' });
  const after = studio.items.get(item.id)!.contentMd;
  console.log('--- copyedit summary:', r.summary, '\n--- after:\n' + after);
  assert.equal(r.changed, true);
  for (const t of protectedTokens(POST)) assert.ok(after.includes(t), `kept ${t}`);
  assert.doesNotMatch(after, /Their are/);
  assert.doesNotMatch(after, /\[TK\]/, 'suggest mode writes no generated spans');
  assert.ok((r.corrections ?? []).length > 0);
});

test('live: write drafts one disclosed post from a prompt and notes', { skip: !live, timeout: 180_000 }, async () => {
  const { ctx, studio } = await context();
  const r = await runWrite(ctx, { prompt: 'A short fragment on why a reading list is worth keeping by hand', notes: '- I keep mine in a text file\n- it shows what I actually read, not what I meant to', kind: 'fragment' });
  const draft = studio.items.get(r.itemId)!;
  console.log('--- write summary:', r.summary, '\n--- draft:\n' + draft.contentMd);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.kind, 'fragment');
  assert.match(draft.contentMd, /\[TK\]impyrt claude-sonnet-5-5=[\s\S]+\[\/TK\]$/);
  assert.equal(draft.contentMd.match(/impyrt/g)?.length, 1, 'one disclosure, not a doubled prefix');
  assert.equal(studio.writes.length, 1);
});

test('live: the chat router turns a plain request into a copyedit ticket', { skip: !live, timeout: 180_000 }, async () => {
  const { Coauthor } = await import('../src/coauthor.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { folderWith, CONFIG } = await import('./helpers.ts');
  const g = await granted();
  const co = new Coauthor({ config: CONFIG, grants: new Map([['test', g.grant]]), folder: folderWith({}), dataDir: mkdtempSync(join(tmpdir(), 'coauthor-live-')), mode: 'host', fetch: g.studio.fetch, providerFor: () => new AnthropicProvider(MODEL, process.env.ANTHROPIC_API_KEY!) });
  const replies = await co.message('please proofread 0007xxxxxxxxxxxxxxxxxxxxxx and just make the edits');
  console.log('--- router replies:', replies.map(r => r.text));
  const [t] = co.queue.all();
  assert.ok(t, 'a ticket was made');
  assert.equal(t.input.kind, 'copyedit');
  assert.equal(t.input.kind === 'copyedit' && t.input.itemId, '0007xxxxxxxxxxxxxxxxxxxxxx');
  assert.equal(t.input.kind === 'copyedit' && t.input.mode, 'auto');
  co.worker.stop();
});
