import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { latestPeriod, occurrenceBefore, checkSchedule } from '../src/schedule.ts';
import { classify, dueDigests, escapeMarkdown, isDigest, itemDate, passages, passageText, plainText, runDigest, titleFrom, titlePattern, type DigestConfig } from '../src/digest.ts';
import type { Version } from '../src/blyg.ts';
import { gatherFacts } from '../src/context.ts';
import { FakeProvider } from '../src/model.ts';
import { Coauthor } from '../src/coauthor.ts';
import { loadConfig } from '../src/config.ts';
import { localApp, main, parseArgs, runCommand } from '../src/cli.ts';
import { BLYG, CONFIG, folderWith, granted } from './helpers.ts';
import { Grant, type GrantState } from '../src/oauth.ts';
import { JsonStore } from '../src/store.ts';
import { BlygClient } from '../src/blyg.ts';
import { fakeSelectionText, type FakeVersion } from './fake-studio.ts';

const LA = 'America/Los_Angeles';
const WEEKLY: DigestConfig = { name: 'weekly', blyg: 'test', schedule: { every: 'week', day: 'sat', time: '08:00', timezone: LA } };
const NOW = Date.parse('2026-12-19T17:00:00Z'); // Saturday 09:00 PST
const T = (iso: string) => Date.parse(iso);

test('schedule: the latest Saturday 08:00 in Los Angeles, and the week before it', () => {
  const p = latestPeriod(WEEKLY.schedule, NOW);
  assert.equal(new Date(p.end).toISOString(), '2026-12-19T16:00:00.000Z');
  assert.equal(new Date(p.start).toISOString(), '2026-12-12T16:00:00.000Z');
  // One minute before Saturday 08:00, the period is the previous week's.
  assert.equal(new Date(latestPeriod(WEEKLY.schedule, T('2026-12-19T15:59:00Z')).end).toISOString(), '2026-12-12T16:00:00.000Z');
  // Across the spring DST change the wall-clock time holds: 08:00 PDT is 15:00Z.
  const dst = latestPeriod(WEEKLY.schedule, T('2027-03-20T20:00:00Z'));
  assert.equal(new Date(dst.end).toISOString(), '2027-03-20T15:00:00.000Z');
  assert.equal(new Date(dst.start).toISOString(), '2027-03-13T16:00:00.000Z');
  // Monthly on the 31st falls on February's last day; daily is every day.
  assert.equal(new Date(occurrenceBefore({ every: 'month', day: 31, time: '06:30' }, T('2027-03-10T00:00:00Z'))).toISOString(), '2027-02-28T06:30:00.000Z');
  assert.equal(new Date(occurrenceBefore({ every: 'day', time: '23:00', timezone: 'Asia/Kolkata' }, T('2026-12-19T12:00:00Z'))).toISOString(), '2026-12-18T17:30:00.000Z');
  assert.match(checkSchedule({ every: 'week', day: 'someday' })!, /needs day/);
  assert.match(checkSchedule({ every: 'month', day: 0 })!, /1–31/);
  assert.match(checkSchedule({ every: 'day', time: '25:00' })!, /HH:MM/);
  assert.match(checkSchedule({ every: 'day', timezone: 'Mars/Olympus' })!, /unknown timezone/);
});

const v = (version: number, publishedAt: string, extra: Partial<Version> = {}): Version => ({ kind: 'thread', itemId: 'x', version, contentMd: '', contentHtml: '<p>x</p>', publishedAt, note: null, ...extra });

test('lookup: new by first publication, updated by a major change note or classification', () => {
  const p = latestPeriod(WEEKLY.schedule, NOW);
  const inP = (iso: string) => T(iso) > p.start && T(iso) <= p.end;
  const c = (versions: Version[]) => classify('test', { id: 'i', kind: 'thread' }, versions, inP, p.start);
  assert.equal(c([v(1, '2026-12-14T18:00:00Z')])?.section, 'new');
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { note: 'major: rewrote it' })])?.section, 'updated');
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { note: 'Major rewrite' })])?.note, 'Major rewrite');
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { changeClass: { category: 'major' } })])?.section, 'updated');
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { note: 'minor: a typo, not a major one' })]), undefined);
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { note: 'majorly tidied' })]), undefined, '"major" must be the leading word');
  assert.equal(c([v(1, '2026-11-01T00:00:00Z'), v(2, '2026-12-20T00:00:00Z', { note: 'major: after the period' })]), undefined);
  assert.equal(c([v(1, '2026-12-14T00:00:00Z'), v(2, '2026-12-17T00:00:00Z', { kind: 'withdrawn' })]), undefined, 'withdrawn by the end of the period');
  // A version after the period's end is not what the digest describes.
  assert.equal(c([v(1, '2026-12-14T00:00:00Z'), v(2, '2026-12-20T00:00:00Z')])?.version.version, 1);
  assert.equal(c([v(1, '2026-12-12T16:00:00Z')]), undefined, 'the start instant belongs to the previous period');
  assert.equal(c([v(1, '2026-12-19T16:00:00Z')])?.section, 'new', 'the end instant belongs to this one');
});

const LONG_HTML = [
  '<h1>On rewrites</h1>',
  '<p>The first paragraph opens the argument and runs on for a while so the item is long. It has a second sentence that keeps going with more words.</p>',
  '<blockquote class="blyg-transclusion"><p>Quoted words from somebody else entirely.</p></blockquote>',
  '<p>The second paragraph claims <em>stars</em> matter and 5 * 3 = 15 [in brackets] &amp; more. It ends here with a short line.</p>',
  '<p>A third paragraph adds a closing thought about small tools, long enough to pass three hundred characters in all.</p>',
].join('');

test('passages: the author\'s own sentences, never quoted layers or headings; exact text back', () => {
  const ps = passages(LONG_HTML);
  assert.ok(!ps.some(p => /Quoted words|On rewrites/.test(p.text)));
  assert.equal(ps[2].text, 'The second paragraph claims stars matter and 5 * 3 = 15 [in brackets] & more.');
  assert.equal(passageText(ps, 3, 4), 'The second paragraph claims stars matter and 5 * 3 = 15 [in brackets] & more. It ends here with a short line.');
  assert.equal(passageText(ps, 2, 3), undefined, 'a run may not cross paragraphs');
  assert.equal(passageText(ps, 4, 3), undefined);
  assert.equal(passageText(ps, 1, 2, 60), ps[0].text, 'trimmed to the limit, never below one passage');
  // Escaped, the passage renders back to the item's own words.
  const unescaped = escapeMarkdown(ps[2].text).replace(/\\([!-/:-@[-`{-~])/g, '$1');
  assert.equal(unescaped, ps[2].text);
  assert.ok(fakeSelectionText(LONG_HTML).includes(ps[2].text));
  assert.ok(plainText(LONG_HTML).length > 300);
});

test('titles and dates follow the template and the timezone', () => {
  const end = T('2026-12-19T16:00:00Z');
  assert.equal(titleFrom('Update {dd} {MON} {yy}: {highlight}', end, LA, 'X'), 'Update 19 DEC 26: X');
  assert.equal(titleFrom('{Month} {d}, {yyyy} — {highlight}', T('2027-01-05T07:00:00Z'), LA, 'Y'), 'January 4, 2027 — Y');
  assert.equal(itemDate('2026-12-14T18:00:00Z', LA), 'Monday Dec 14');
  assert.equal(itemDate('2026-12-14T18:05:00Z', LA, true), 'Monday Dec 14, 10:05 am');
  const pat = titlePattern('Update {dd} {Mon} {yy}: {highlight}');
  assert.ok(isDigest('# Update 12 Dec 26: [TK]impyrt claude-sonnet-5-5=Small tools[/TK]\n\n- x', pat));
  assert.ok(!isDigest('# Update on the lidar\n\ntext', pat));
});

/** A blyg with one of everything the lookup must sort out. */
async function blyg() {
  const g = await granted();
  const seed = (contentMd: string, updated: string, versions: FakeVersion[], extra: { status?: 'draft' | 'public'; kind?: 'fragment' | 'thread' } = {}) =>
    g.studio.seed({ contentMd, updated, versions, version: versions.length, kind: extra.kind ?? 'thread', status: extra.status ?? 'public' });
  const s = {
    short: seed('Small tools win because they finish.', '2026-12-14T18:00:00Z', [{ version: 1, contentHtml: '<p>Small tools win because they finish.</p>', publishedAt: '2026-12-14T18:00:00Z', kind: 'fragment' }], { kind: 'fragment' }),
    later: seed('A note.', '2026-12-19T17:00:00Z', [
      { version: 1, contentHtml: '<p>A note on Tuesday.</p>', publishedAt: '2026-12-15T18:00:00Z' },
      { version: 2, contentHtml: '<p>A note, edited after the period.</p>', publishedAt: '2026-12-19T17:00:00Z' },
    ]),
    long: seed('# On rewrites', '2026-12-16T20:00:00Z', [{ version: 1, contentHtml: LONG_HTML, publishedAt: '2026-12-16T20:00:00Z' }]),
    major: seed('Old essay.', '2026-12-17T19:00:00Z', [
      { version: 1, contentHtml: '<p>Old essay, first take.</p>', publishedAt: '2026-11-01T00:00:00Z' },
      { version: 2, contentHtml: '<p>Old essay, second take with a new argument.</p>', publishedAt: '2026-12-17T19:00:00Z', note: 'major: rewrote the argument' },
    ]),
    classified: seed('Another.', '2026-12-18T19:00:00Z', [
      { version: 1, contentHtml: '<p>Another old one.</p>', publishedAt: '2026-10-01T00:00:00Z' },
      { version: 2, contentHtml: '<p>Another old one, changed in substance.</p>', publishedAt: '2026-12-18T19:00:00Z', changeClass: { category: 'major' } },
    ]),
    minor: seed('Typo fixed.', '2026-12-17T10:00:00Z', [
      { version: 1, contentHtml: '<p>Typo fixed.</p>', publishedAt: '2026-11-01T00:00:00Z' },
      { version: 2, contentHtml: '<p>Typo fixed!</p>', publishedAt: '2026-12-17T10:00:00Z', note: 'minor: typo' },
    ]),
    editedOnly: seed('Edited, not republished.', '2026-12-18T10:00:00Z', [{ version: 1, contentHtml: '<p>Edited, not republished.</p>', publishedAt: '2026-12-01T00:00:00Z' }]),
    lastDigest: seed('# Digest 12 Dec 26: x', '2026-12-13T19:00:00Z', [{ version: 1, contentMd: '# Digest 12 Dec 26: [TK]impyrt claude-sonnet-5-5=Small tools[/TK]\n\n![[x]]', contentHtml: '<h1>Digest 12 Dec 26: Small tools</h1>', publishedAt: '2026-12-13T19:00:00Z' }]),
    old: seed('Older.', '2026-12-01T00:00:00Z', [{ version: 1, contentHtml: '<p>Older.</p>', publishedAt: '2026-12-01T00:00:00Z' }]),
    draft: seed('A draft.', '2026-12-17T00:00:00Z', [], { status: 'draft' }),
  };
  return { ...g, s };
}

const ANSWER = {
  highlight: 'small tools and big rewrites',
  themes: ['finishing over polishing', 'rewriting old arguments', 'notes in passing'],
  entries: [
    { ref: 1, summary: 'Why small tools win', quote: null },
    { ref: 2, summary: 'A note in passing', quote: null },
    { ref: 3, summary: 'An essay on rewrites', quote: { from: 3, to: 3 } },
    { ref: 4, summary: 'The old essay, with its argument rewritten', quote: null },
    { ref: 5, summary: 'Another old piece, changed in substance', quote: null },
  ],
};

async function run(over: Partial<DigestConfig> = {}, answer: unknown = ANSWER, opts: { dryRun?: boolean; refuse?: (b: Awaited<ReturnType<typeof blyg>>) => string[] } = {}) {
  const b = await blyg();
  for (const id of opts.refuse?.(b) ?? []) b.studio.refuse.add(id);
  const provider = new FakeProvider('claude-sonnet-5-5', [answer]);
  const log: string[] = [];
  const ctx = { client: b.client, facts: await gatherFacts(b.client), voice: [], house: '', provider, log: (s: string) => log.push(s) };
  const out = await runDigest(ctx, { cfg: { ...WEEKLY, ...over }, sources: [{ name: 'test', client: b.client }], period: latestPeriod(WEEKLY.schedule, NOW), exclude: new Set(), dryRun: opts.dryRun });
  return { ...b, out, provider, log };
}

test('digest: new then updated, each dated, summarised and quoted; only the words are generated', async () => {
  const { out, s, studio, provider } = await run();
  const ids = out.plan.entries.map(e => e.id);
  assert.deepEqual(ids, [s.short.id, s.later.id, s.long.id, s.major.id, s.classified.id]);
  for (const id of [s.minor.id, s.editedOnly.id, s.lastDigest.id, s.old.id, s.draft.id]) assert.ok(!out.markdown!.includes(id), `${id} is not in the digest`);
  const md = out.markdown!;
  const M = 'claude-sonnet-5-5';
  assert.equal(md.split('\n')[0], `# Digest 19 Dec 26: [TK]impyrt ${M}=small tools and big rewrites[/TK]`);
  assert.match(md, new RegExp(`^- \\[TK\\]impyrt ${M}=finishing over polishing\\[/TK\\]$`, 'm'));
  assert.ok(md.indexOf('## New') < md.indexOf('## Updates'));
  assert.ok(md.includes(`[TK]impyrt ${M}=Why small tools win[/TK] (Monday Dec 14):\n\n![[${s.short.id}]]\n`), 'a short item is quoted whole');
  assert.ok(md.includes(`(Tuesday Dec 15):\n\n![[${s.later.id}]]`));
  assert.ok(md.includes(`[TK]impyrt ${M}=An essay on rewrites[/TK] (Wednesday Dec 16):\n\n![[${s.long.id}]]\n> The second paragraph claims stars matter and 5 \\* 3 \\= 15 \\[in brackets\\] \\& more.\n`), 'a long item by the chosen passage, escaped');
  assert.ok(md.includes(`(Thursday Dec 17):\n\n![[${s.major.id}]]`));
  // No directive sits inside a generated scope, and every scope is closed on its line.
  for (const line of md.split('\n')) assert.equal((line.match(/\[TK\]/g) ?? []).length, (line.match(/\[\/TK\]/g) ?? []).length, line);
  const draft = studio.items.get(out.result.itemId)!;
  assert.equal(draft.status, 'draft');
  assert.equal(draft.kind, 'thread');
  assert.equal(studio.previews.length, 1, 'the studio checked the quotes once and accepted them');
  // The model saw numbered passages only for the long item, and the change note.
  const prompt = provider.calls[0].prompt;
  assert.match(prompt, /\[3\] The second paragraph claims/);
  assert.match(prompt, /Change note: major: rewrote the argument/);
  assert.equal((prompt.match(/Numbered passages/g) ?? []).length, 1);
  // The scan stopped at the first item older than the period.
  assert.equal(studio.counts.versionReads, 10 - 1 /* draft */ - 1 /* old */);
});

test('digest: a refused quote falls back to a link, noted for the owner', async () => {
  const { out, s, studio } = await run({}, ANSWER, { refuse: b => [b.s.long.id] });
  const md = out.markdown!;
  assert.ok(md.includes(`(Wednesday Dec 16):\n\n[[${s.long.id}]]\n`));
  assert.match(md, new RegExp(`^/\\* coauthor: The studio refused the passage quoted from ${s.long.id}`, 'm'));
  assert.equal(studio.previews.length, 2);
});

test('digest: an unusable passage choice quotes the opening instead; a dry run calls no model and writes nothing', async () => {
  const bad = { ...ANSWER, entries: ANSWER.entries.map(e => (e.ref === 3 ? { ...e, quote: { from: 2, to: 3 } } : e)) };
  const { out } = await run({}, bad);
  assert.match(out.markdown!, /> The first paragraph opens the argument/);
  assert.match(out.markdown!, /No usable passage was chosen/);
  const dry = await run({}, ANSWER, { dryRun: true });
  assert.equal(dry.provider.calls.length, 0);
  assert.equal(dry.out.result.itemId, '');
  assert.equal(dry.studio.writes.length, 0);
  assert.equal(dry.out.plan.entries.length, 5);
});

test('digest: a quiet period writes nothing and calls no model', async () => {
  const g = await granted();
  const provider = new FakeProvider('m', []);
  const ctx = { client: g.client, facts: await gatherFacts(g.client), voice: [], house: '', provider, log: () => {} };
  const out = await runDigest(ctx, { cfg: WEEKLY, sources: [{ name: 'test', client: g.client }], period: latestPeriod(WEEKLY.schedule, NOW), exclude: new Set() });
  assert.equal(out.result.itemId, '');
  assert.match(out.result.summary, /Nothing new or majorly updated/);
  assert.equal(provider.calls.length, 0);
});

test('schedule state: due once per period, not after the grace window', () => {
  const due = dueDigests([WEEKLY], {}, NOW);
  assert.equal(due.length, 1);
  assert.deepEqual(dueDigests([WEEKLY], { weekly: { lastPeriod: due[0].key } }, NOW), []);
  assert.deepEqual(dueDigests([WEEKLY], {}, T('2026-12-22T17:00:00Z')), [], 'three days late: skipped, not posted late');
});

test('the host scheduler queues a due digest once and the worker drafts it', async () => {
  const b = await blyg();
  let clock = NOW;
  const co = new Coauthor({ config: { ...CONFIG, digests: [WEEKLY] }, grants: new Map([['test', b.grant]]), folder: folderWith({}), dataDir: mkdtempSync(join(tmpdir(), 'coauthor-dg-')), mode: 'host', fetch: b.studio.fetch, providerFor: () => new FakeProvider('claude-sonnet-5-5', [ANSWER]), now: () => clock });
  const [t] = co.scheduleTick();
  assert.equal(t.input.kind, 'digest');
  assert.equal(t.caller, 'schedule');
  assert.deepEqual(co.scheduleTick(), [], 'claimed: not queued twice');
  for (let i = 0; i < 100 && co.queue.get(t.id)!.status !== 'done' && co.queue.get(t.id)!.status !== 'failed'; i++) await new Promise(r => setTimeout(r, 10));
  const done = co.queue.get(t.id)!;
  assert.equal(done.status, 'done', done.error);
  assert.ok(b.studio.items.get(done.result!.itemId));
  assert.equal(co.digestState().weekly.runs?.[0].itemId, done.result!.itemId);
  // Next week the run before it is excluded by id, and it is due again.
  clock = T('2026-12-26T17:00:00Z');
  assert.equal(co.claimDue(clock).length, 1);
});

test('config: digests are checked when coauthor.json loads', () => {
  const folder = (digests: unknown) => folderWith({ 'coauthor.json': JSON.stringify({ ...CONFIG, digests }) });
  assert.equal(loadConfig(folder([WEEKLY])).digests?.[0].name, 'weekly');
  assert.throws(() => loadConfig(folder([{ ...WEEKLY, blyg: 'nope' }])), /no blyg named nope/);
  assert.throws(() => loadConfig(folder([{ ...WEEKLY, schedule: { every: 'week', day: 'funday' } }])), /needs day/);
  assert.throws(() => loadConfig(folder([{ ...WEEKLY, title: 'Weekly' }])), /\{highlight\}/);
  assert.throws(() => loadConfig(folder([WEEKLY, WEEKLY])), /listed twice/);
});

test('the command: run digest --due --dry-run lists without claiming; schedule prints a cron line', async () => {
  const b = await blyg();
  const folder = folderWith({ 'coauthor.json': JSON.stringify({ ...CONFIG, digests: [{ ...WEEKLY, schedule: { ...WEEKLY.schedule, every: 'day' } }] }) });
  const provider = new FakeProvider('claude-sonnet-5-5', [ANSWER]);
  const app = localApp({ ...CONFIG, digests: [{ ...WEEKLY, schedule: { ...WEEKLY.schedule, every: 'day' } }] }, folder, { dataDir: mkdtempSync(join(tmpdir(), 'coauthor-dc-')), fetch: b.studio.fetch, providerFor: () => provider });
  const g = app.grants.get('test')!;
  await g.complete(b.studio.consent(await g.authorizationUrl()));
  const lines: string[] = [];
  const out = { log: (s: string) => lines.push(s), err: () => {} };
  assert.equal(await runCommand(parseArgs(['run', 'digest', '--due', '--dry-run', '--json', '--folder', folder]), out, app), 0);
  assert.equal(JSON.parse(lines[0]).ran.length, 1);
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(app.coauthor!.digestState(), {}, 'a dry run claims nothing');
  const cron: string[] = [];
  assert.equal(await main(['schedule', '--folder', folder], { log: s => cron.push(s), err: () => {} }), 0);
  assert.match(cron.join('\n'), /^7 \* \* \* \* BLYG_FOLDER='.+' '.+' run digest --due >> /m);
});

/** A blyg whose grant asked for owner:publish, as a `publish: true` digest's does. */
async function publishingBlyg(untick: string[] = []) {
  const b = await blyg();
  const grant = new Grant({ blyg: BLYG, redirectUri: 'https://agent.example.test/oauth/callback', store: new JsonStore<GrantState>(mkdtempSync(join(tmpdir(), 'coauthor-pub-')), 'oauth/test.json'), fetch: b.studio.fetch, extraScopes: ['owner:publish', 'owner:manage'] });
  assert.deepEqual(grant.scopes, ['offline_access', 'owner:read', 'owner:draft', 'owner:publish'], 'only owner:publish may be added');
  await grant.complete(b.studio.consent(await grant.authorizationUrl(), { untick }));
  return { ...b, grant, client: new BlygClient(BLYG, () => grant.accessToken(), b.studio.fetch) };
}
async function runWith(b: Awaited<ReturnType<typeof publishingBlyg>>, cfg: Partial<DigestConfig>) {
  const ctx = { client: b.client, facts: await gatherFacts(b.client), voice: [], house: '', provider: new FakeProvider('claude-sonnet-5-5', [ANSWER]), log: () => {} };
  return runDigest(ctx, { cfg: { ...WEEKLY, ...cfg }, sources: [{ name: 'test', client: b.client }], period: latestPeriod(WEEKLY.schedule, NOW), exclude: new Set() });
}

test('publish: true publishes once the preview is clean; the default leaves a draft', async () => {
  const b = await publishingBlyg();
  const out = await runWith(b, { publish: true });
  assert.deepEqual(b.studio.publishes, [out.result.itemId]);
  assert.equal(out.result.published?.version, 1);
  assert.equal(out.result.published?.url, `${BLYG.origin}t/${out.result.itemId}/`);
  assert.equal(b.studio.items.get(out.result.itemId)!.status, 'public');
  const off = await publishingBlyg();
  const kept = await runWith(off, {});
  assert.equal(off.studio.publishes.length, 0);
  assert.equal(kept.result.published, undefined);
});

test('publish: a refused quote still publishes once the fallback passes; a grant without owner:publish leaves the draft', async () => {
  const b = await publishingBlyg();
  b.studio.refuse.add([...b.studio.items.values()].find(i => i.contentMd === '# On rewrites')!.id);
  const out = await runWith(b, { publish: true });
  assert.equal(b.studio.previews.length, 2, 'refused, fell back to a link, accepted');
  assert.equal(b.studio.publishes.length, 1);
  const narrow = await publishingBlyg(['owner:publish']);
  const held = await runWith(narrow, { publish: true });
  assert.equal(narrow.studio.publishes.length, 0);
  assert.equal(narrow.studio.items.get(held.result.itemId)!.status, 'draft');
  assert.match(held.result.summary, /Not published: .*403.*the draft waits for you/);
});

test('publish: a preview that never accepts the text is not published', async () => {
  const b = await publishingBlyg();
  // An item the preview refuses outright, even as a whole quote: the fallback is a link,
  // which the fake accepts, so make every directive line fail by removing the target.
  const fetchFail: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/preview')) return Response.json({ html: '', scopes: [], errors: [{ id: 'zzzzzzzzzzzzzzzzzzzzzzzzzz', reason: 'unknown item' }] });
    return b.studio.fetch(input, init);
  };
  const client = new BlygClient(BLYG, () => b.grant.accessToken(), fetchFail);
  const ctx = { client, facts: await gatherFacts(client), voice: [], house: '', provider: new FakeProvider('claude-sonnet-5-5', [ANSWER]), log: () => {} };
  const out = await runDigest(ctx, { cfg: { ...WEEKLY, publish: true }, sources: [{ name: 'test', client }], period: latestPeriod(WEEKLY.schedule, NOW), exclude: new Set() });
  assert.equal(b.studio.publishes.length, 0);
  assert.match(out.result.summary, /preview did not accept/);
});

test('a client registered before publish was configured registers again for it', async () => {
  const b = await blyg();
  const store = new JsonStore<GrantState>(mkdtempSync(join(tmpdir(), 'coauthor-rereg-')), 'oauth/test.json');
  const make = (extraScopes: string[]) => new Grant({ blyg: BLYG, redirectUri: 'https://agent.example.test/oauth/callback', store, fetch: b.studio.fetch, extraScopes });
  const before = b.studio.registrations.length;
  await make([]).authorizationUrl();
  await make([]).authorizationUrl();
  assert.equal(b.studio.registrations.length, before + 1);
  const url = new URL(await make(['owner:publish']).authorizationUrl());
  assert.equal(b.studio.registrations.length, before + 2);
  assert.match(String(b.studio.registrations.at(-1)!.scope), /owner:publish/);
  assert.match(url.searchParams.get('scope')!, /owner:publish/);
});

test('every item gets a summary and a quote by default; maxItems moves the rest to Also', async () => {
  const all = await run();
  assert.ok(!all.out.markdown!.includes('## Also'));
  assert.equal((all.out.markdown!.match(/^!\[\[[0-9a-z]{26}\]\]$/gm) ?? []).length, 5);
  const capped = await run({ maxItems: 2 });
  const md = capped.out.markdown!;
  assert.equal((md.match(/^!\[\[[0-9a-z]{26}\]\]$/gm) ?? []).length, 2);
  assert.match(md, /## Also\n\n(- \[\[[0-9a-z]{26}\]\] \([A-Z][a-z]+day [A-Z][a-z]{2} \d+\)\n){3}/);
});
