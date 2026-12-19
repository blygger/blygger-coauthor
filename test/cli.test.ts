import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_INSTRUCTIONS, jobInput, localApp, main, parseArgs, runCommand, statusCommand, UsageError } from '../src/cli.ts';
import { FakeProvider } from '../src/model.ts';
import { isLoopback } from '../src/oauth.ts';
import { CONFIG, folderWith } from './helpers.ts';
import { fakeStudio } from './fake-studio.ts';

const DRAFT = '# Lab notebook: stuff\n\n/* coauthor: rough draft */\n\nI counted 177 things and stoped.\n';

function capture() {
  const lines: string[] = [], errs: string[] = [];
  return { out: { log: (s: string) => lines.push(s), err: (s: string) => errs.push(s) }, lines, errs };
}

/** A blyg folder with coauthor.json and one inbox entry, and a local-mode app over a fake studio. */
async function setup(answer: unknown, opts: { grant?: boolean; git?: boolean } = {}) {
  const folder = folderWith({ 'coauthor.json': JSON.stringify(CONFIG), 'voice/voice.md': '<!-- placeholder -->', 'inbox/2026-12-11_stuff/post.md': DRAFT, 'inbox/2026-12-11_stuff/brief.md': 'Keep the numbers.' });
  if (opts.git) execFileSync('git', ['-C', folder, 'init', '-q']);
  const dataDir = mkdtempSync(join(tmpdir(), 'coauthor-cli-'));
  const studio = fakeStudio({ now: Date.now });
  const provider = new FakeProvider('sonnet', [answer]);
  const app = localApp(CONFIG, folder, { dataDir, fetch: studio.fetch, providerFor: () => provider });
  const grant = app.grants.get('test')!;
  if (opts.grant !== false) await grant.complete(studio.consent(await grant.authorizationUrl()));
  return { folder, app, studio, provider, grant };
}

test('arguments: commands, valued and boolean flags, usage errors', () => {
  assert.deepEqual(parseArgs([]), { command: 'ui', args: [], flags: {} });
  assert.deepEqual(parseArgs(['run', 'inbox', 'x', '--instructions', 'light', '--json']), { command: 'run', args: ['inbox', 'x'], flags: { instructions: 'light', json: true } });
  assert.equal(parseArgs(['status', '--folder=/a b']).flags.folder, '/a b');
  assert.throws(() => parseArgs(['run', '--brief']), UsageError);
  assert.throws(() => parseArgs(['run', '--publish']), /unknown flag --publish/);
  assert.deepEqual(jobInput(parseArgs(['run', 'inbox', 'inbox/2026-12-11_stuff/'])), { kind: 'inbox', name: '2026-12-11_stuff', instructions: DEFAULT_INSTRUCTIONS });
  assert.deepEqual(jobInput(parseArgs(['run', 'copyedit', '--item', 'abc', '--mode', 'auto'])), { kind: 'copyedit', itemId: 'abc', mode: 'auto' });
  assert.throws(() => jobInput(parseArgs(['run', 'copyedit', '--item', 'abc', '--mode', 'publish'])), /suggest or auto/);
  assert.throws(() => jobInput(parseArgs(['run', 'publish'])), UsageError);
});

test('a usage error exits 2 and prints the usage; help exits 0', async () => {
  const c = capture();
  assert.equal(await main(['frobnicate'], c.out), 2);
  assert.match(c.errs.join('\n'), /unknown command frobnicate[\s\S]*coauthor run inbox/);
  assert.equal(await main(['--help'], capture().out), 0);
});

test('local grants register with the loopback callback', async () => {
  const { grant, studio } = await setup(null, { grant: false });
  assert.equal(grant.redirectUri, 'http://127.0.0.1:8765/oauth/callback');
  assert.ok(isLoopback(grant.redirectUri) && !isLoopback('https://coauthor.exe.xyz/oauth/callback'));
  await grant.authorizationUrl();
  assert.equal(studio.registrations.length, 1);
  assert.equal(studio.registrations[0].client_name, 'coauthor (local)');
});

test('run inbox: one draft, recorded as a ticket, folder read without a pull, exit 0', async () => {
  const { folder, app, studio, provider } = await setup({ kind: 'fragment', contentMd: DRAFT.replace('stoped', 'stopped'), links: [], questions: ['Is 177 right?'], summary: 'Fixed a typo.' }, { git: true });
  const c = capture();
  const code = await runCommand(parseArgs(['run', 'inbox', '2026-12-11_stuff', '--folder', folder]), c.out, app);
  assert.equal(code, 0, c.errs.join('\n'));
  assert.equal(provider.calls.length, 1);
  assert.match(provider.calls[0].prompt, new RegExp(DEFAULT_INSTRUCTIONS.replace(/[.]/g, '\\.')));
  const [t] = app.coauthor!.queue.all();
  assert.equal(t.status, 'done');
  assert.equal(t.caller, 'cli');
  assert.ok(t.log.some(l => /as it is on disk \(local mode, no pull\)/.test(l.text)));
  assert.ok(!t.log.some(l => /pulled|could not pull/.test(l.text)));
  const item = studio.items.get(t.result!.itemId)!;
  assert.equal(item.status, 'draft');
  assert.match(c.lines.join('\n'), /Draft: https:\/\/[\s\S]*Is 177 right\?[\s\S]*Nothing was published\./);
});

test('run --json: one JSON line; a failed job exits 1 and is recorded', async () => {
  const ok = await setup({ kind: 'fragment', contentMd: DRAFT, links: [], questions: [], summary: 'No changes.' });
  const c = capture();
  assert.equal(await runCommand(parseArgs(['run', 'inbox', '2026-12-11_stuff', '--folder', ok.folder, '--json']), c.out, ok.app), 0);
  const j = JSON.parse(c.lines[0]);
  assert.equal(j.ok, true);
  assert.match(j.itemId, /^[0-9a-z]{26}$/);
  assert.equal(c.errs.length, 0, 'no progress lines in JSON mode');

  // A polish that changes a number is refused by code, so no draft: exit 1.
  const bad = await setup({ kind: 'fragment', contentMd: DRAFT.replace('177', '178'), links: [], questions: [], summary: 'x' });
  const d = capture();
  assert.equal(await runCommand(parseArgs(['run', 'inbox', '2026-12-11_stuff', '--folder', bad.folder, '--json']), d.out, bad.app), 1);
  assert.equal(JSON.parse(d.lines[0]).ok, false);
  assert.equal(bad.app.coauthor!.queue.all()[0].status, 'failed');
  assert.equal([...bad.studio.items.values()].filter(i => i.status === 'draft').length, 0);
});

test('without a grant from this machine, run refuses before any model call', async () => {
  const { folder, app, provider } = await setup(null, { grant: false });
  const c = capture();
  assert.equal(await runCommand(parseArgs(['run', 'inbox', '2026-12-11_stuff', '--folder', folder]), c.out, app), 1);
  assert.match(c.errs[0], /coauthor grant/);
  assert.equal(provider.calls.length, 0);
});

test('status: exit 0 with a grant, 1 without', async () => {
  const yes = await setup(null);
  const c = capture();
  assert.equal(await statusCommand(parseArgs(['status', '--folder', yes.folder]), c.out, yes.app), 0);
  assert.match(c.lines.join('\n'), /test: granted/);
  const no = await setup(null, { grant: false });
  assert.equal(await statusCommand(parseArgs(['status', '--folder', no.folder]), capture().out, no.app), 1);
});

test('a folder without coauthor.json is a usage error', async () => {
  const c = capture();
  writeFileSync(join(mkdtempSync(join(tmpdir(), 'x-')), 'note'), '');
  assert.equal(await main(['inbox', '--folder', tmpdir()], c.out), 2);
  assert.match(c.errs[0], /has no coauthor\.json/);
});
