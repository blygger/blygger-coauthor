// The `coauthor` command: local mode (docs/design.md §3.4). No service, no VM, no
// schedule: each invocation runs to completion and exits. It reads the blyg folder from
// its local path and never writes to it, keeps its grant and state in
// ~/.local/state/coauthor/, and makes its model calls through headless `claude -p` on the
// owner's own plan (`local.models` in coauthor.json).
//
//   coauthor [ui]                                    the local web UI (chat and queue), until Ctrl-C
//   coauthor run inbox ENTRY [--instructions TEXT]   polish an inbox draft into a studio draft
//   coauthor run write --brief PATH [--notes PATH] [--thread|--fragment]
//   coauthor run copyedit --item ID [--mode suggest|auto]
//   coauthor run digest [NAME] [--due] [--dry-run]   the latest period's digest (--due: only digests not yet run)
//   coauthor schedule [--launchd]                    a crontab line (or launchd job) that runs due digests
//   coauthor inbox                                   list the inbox
//   coauthor grant                                   connect this machine to the blyg (loopback consent)
//   coauthor status                                  grants, deadlines, studio versions
//
// Common flags: --folder PATH (else $BLYG_FOLDER), --blyg NAME (needed only with several
// blygs), --json. Exit status: 0 when the job succeeded (for `run`, a draft exists),
// 1 when it failed, 2 for a usage error.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { chooseBlyg, loadConfig, type Config } from './config.ts';
import { createApp, health, LOCAL_PORT, serve, stateDir, type App } from './server.ts';
import { Auth } from './auth.ts';
import { listInbox } from './inbox.ts';
import { dueDigests } from './digest.ts';
import { checkStudio } from './studio.ts';
import { connectedPage, problemPage } from './pages.ts';
import type { Ticket, TicketInput } from './tickets.ts';

export const DEFAULT_INSTRUCTIONS = 'Copyedit and polish per the brief, light edit only.';

const USAGE = `coauthor — the blyg writer/editor agent, local mode (it never publishes)

  coauthor [ui]                                   local web UI (chat and queue) until Ctrl-C
  coauthor run inbox ENTRY [--instructions TEXT]  polish inbox/ENTRY into a studio draft
  coauthor run write --brief PATH [--notes PATH] [--thread|--fragment]
  coauthor run copyedit --item ID [--mode suggest|auto]
  coauthor run digest [NAME] [--due] [--dry-run]  draft the latest period's digest
                                                  (--due: only those not yet run; --dry-run: list, no model)
  coauthor schedule [--launchd]                   print a crontab line (or launchd job) for due digests
  coauthor inbox                                  list the inbox entries
  coauthor grant                                  connect this machine to the blyg
  coauthor status                                 grant, deadline and studio version

  --folder PATH   the blyg folder (default: $BLYG_FOLDER)
  --blyg NAME     which blyg, when coauthor.json names several
  --json          machine-readable output
`;

export class UsageError extends Error {}

export type Parsed = { command: string; args: string[]; flags: Record<string, string | true> };

const VALUED = new Set(['folder', 'blyg', 'instructions', 'brief', 'notes', 'item', 'mode']);

export function parseArgs(argv: string[]): Parsed {
  const args: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { flags.help = true; continue; }
    if (!a.startsWith('--')) { args.push(a); continue; }
    const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
    if (VALUED.has(name)) {
      const v = inline ?? argv[++i];
      if (v === undefined || (inline === undefined && v.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
      flags[name] = v;
    } else if (['json', 'thread', 'fragment', 'help', 'local', 'due', 'dry-run', 'launchd'].includes(name)) {
      flags[name] = true;
    } else {
      throw new UsageError(`unknown flag --${name}`);
    }
  }
  return { command: args.shift() ?? 'ui', args, flags };
}

const str = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined);

/** Turns `run <kind> …` into the job's input. Reads brief and notes files. */
export function jobInput(p: Parsed): TicketInput {
  const [kind, ...rest] = p.args;
  if (kind === 'inbox') {
    const name = rest[0];
    if (!name) throw new UsageError('run inbox needs an entry name (see `coauthor inbox`)');
    return { kind: 'inbox', name: name.replace(/^inbox\//, '').replace(/\/$/, ''), instructions: str(p.flags.instructions) ?? DEFAULT_INSTRUCTIONS };
  }
  if (kind === 'write') {
    const brief = str(p.flags.brief);
    if (!brief) throw new UsageError('run write needs --brief PATH');
    if (p.flags.thread && p.flags.fragment) throw new UsageError('choose one of --thread and --fragment');
    const notes = str(p.flags.notes);
    return {
      kind: 'write',
      prompt: readFileSync(brief, 'utf8').trim(),
      notes: notes ? readFileSync(notes, 'utf8').trim() : undefined,
      postKind: p.flags.thread ? 'thread' : p.flags.fragment ? 'fragment' : undefined,
    };
  }
  if (kind === 'copyedit') {
    const item = str(p.flags.item);
    if (!item) throw new UsageError('run copyedit needs --item ID');
    const mode = str(p.flags.mode) ?? 'suggest';
    if (mode !== 'suggest' && mode !== 'auto') throw new UsageError('--mode is suggest or auto');
    return { kind: 'copyedit', itemId: item, mode };
  }
  throw new UsageError(`run what? inbox, write, copyedit or digest (not ${kind ?? 'nothing'})`);
}

type Out = { log: (s: string) => void; err: (s: string) => void };
const stdio: Out = { log: s => console.log(s), err: s => console.error(s) };

function folderOf(p: Parsed): string {
  const folder = str(p.flags.folder) ?? process.env.BLYG_FOLDER ?? '';
  if (!folder) throw new UsageError('no blyg folder: pass --folder PATH or set BLYG_FOLDER');
  if (!existsSync(resolve(folder, 'coauthor.json'))) throw new UsageError(`${folder} has no coauthor.json`);
  return resolve(folder);
}

/** The local-mode app: grants with the loopback callback, the runtime, state outside Dropbox. */
export function localApp(config: Config, folder: string, opts: { dataDir?: string; fetch?: typeof fetch; providerFor?: Parameters<typeof createApp>[0]['providerFor'] } = {}): App {
  const dataDir = opts.dataDir ?? stateDir('local');
  // The runtime is created only with an Auth; the one-shot command never serves it.
  const auth = new Auth({ mode: 'local', dataDir, port: LOCAL_PORT });
  return createApp({ config, dataDir, mode: 'local', folder, auth, fetch: opts.fetch, providerFor: opts.providerFor, publicBase: `http://127.0.0.1:${LOCAL_PORT}` });
}

export function report(t: Ticket): string[] {
  const r = t.result!;
  const lines = [`${t.id} done${t.cost ? ` ($${t.cost.toFixed(3)} metered)` : ''}. ${r.summary}`.trim()];
  if (t.input.kind !== 'copyedit') lines.push(`Draft: ${r.url}`);
  else lines.push(r.changed ? `Edited: ${r.url}` : 'No changes were needed.');
  if (r.questions?.length) lines.push('Questions left in the draft as comments:', ...r.questions.map(q => `  • ${q}`));
  if (r.suggestions?.length) lines.push(`Suggestions: ${r.suggestions.length}.`);
  lines.push(r.published ? `Published v${r.published.version}: ${r.published.url}` : 'Nothing was published.');
  return lines;
}

async function run(p: Parsed, out: Out, app?: App): Promise<number> {
  if (p.args[0] === 'digest') return digest(p, out, app);
  const input = jobInput(p);
  const folder = folderOf(p);
  const config = loadConfig(folder);
  const blyg = chooseBlyg(config, str(p.flags.blyg)).name;
  app ??= localApp(config, folder);
  const co = app.coauthor!;
  if (app.grants.get(blyg)!.status().status !== 'granted') {
    out.err(`no grant on ${blyg} from this machine yet: run \`coauthor grant\` first`);
    return 1;
  }
  try {
    const t = await co.runNow(blyg, input, 'cli', p.flags.json ? () => {} : s => out.err(`  ${s}`));
    if (p.flags.json) out.log(JSON.stringify({ ok: true, ticket: t.id, blyg, ...t.result, cost: t.cost }));
    else for (const line of report(t)) out.log(line);
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (p.flags.json) out.log(JSON.stringify({ ok: false, blyg, error: message }));
    else out.err(`failed: ${message}`);
    return 1;
  }
}

/** `run digest`: the latest period now, or with --due every digest whose latest period
 *  has not run yet (what a cron or launchd job calls, hourly or daily). */
async function digest(p: Parsed, out: Out, app?: App): Promise<number> {
  const folder = folderOf(p);
  const config = loadConfig(folder);
  app ??= localApp(config, folder);
  const co = app.coauthor!;
  const dry = Boolean(p.flags['dry-run']);
  if (!config.digests?.length) { out.err('coauthor.json names no digests'); return 1; }
  const jobs = p.flags.due
    ? (dry ? dueDigests(config.digests, co.digestState(), Date.now()) : co.claimDue()).map(d => ({ blyg: d.cfg.blyg, input: { kind: 'digest' as const, name: d.cfg.name, period: d.period, ...(dry ? { dryRun: true } : {}) } }))
    : [co.digestInput(p.args[1], dry)];
  if (!jobs.length) { if (!p.flags.json) out.log('No digest is due.'); else out.log(JSON.stringify({ ok: true, ran: [] })); return 0; }
  let code = 0;
  const ran: unknown[] = [];
  for (const { blyg, input } of jobs) {
    if (app.grants.get(blyg)!.status().status !== 'granted') { out.err(`no grant on ${blyg} from this machine yet: run \`coauthor grant\` first`); code = 1; continue; }
    try {
      const t = await co.runNow(blyg, input, p.flags.due ? 'schedule' : 'cli', p.flags.json ? () => {} : s => out.err(`  ${s}`));
      ran.push({ ticket: t.id, name: input.name, ...t.result, cost: t.cost });
      if (!p.flags.json) for (const line of t.result!.itemId ? report(t) : [t.result!.summary]) out.log(line);
    } catch (e) {
      code = 1;
      const message = e instanceof Error ? e.message : String(e);
      ran.push({ name: input.name, error: message });
      if (!p.flags.json) out.err(`digest ${input.name} failed: ${message}`);
    }
  }
  if (p.flags.json) out.log(JSON.stringify({ ok: code === 0, ran }));
  return code;
}

/** Prints the scheduling entry for this machine. The schedule itself (day, time, zone)
 *  lives in coauthor.json; the job only has to run often enough, hourly here. */
function schedule(p: Parsed, out: Out): number {
  const folder = folderOf(p);
  const config = loadConfig(folder);
  const bin = resolve(process.argv[1] ?? 'coauthor').replace(/src\/cli\.ts$/, 'bin/coauthor');
  const log = `${stateDir('local')}/digest.log`;
  for (const d of config.digests ?? []) out.log(`# ${d.name}: every ${d.schedule.every}${d.schedule.day !== undefined ? ` (${d.schedule.day})` : ''} at ${d.schedule.time ?? '08:00'} ${d.schedule.timezone ?? 'UTC'}, on ${d.blyg}`);
  if (!p.flags.launchd) {
    out.log(`# crontab -e, then add:`);
    out.log(`7 * * * * BLYG_FOLDER='${folder}' '${bin}' run digest --due >> '${log}' 2>&1`);
    return 0;
  }
  out.log(`<!-- ~/Library/LaunchAgents/org.blygger.coauthor.digest.plist; load with launchctl bootstrap gui/$(id -u) <path> -->
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>org.blygger.coauthor.digest</string>
  <key>ProgramArguments</key><array><string>${bin}</string><string>run</string><string>digest</string><string>--due</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>BLYG_FOLDER</key><string>${folder}</string>
    <key>PATH</key><string>${dirname(process.execPath)}:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Minute</key><integer>7</integer></dict>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>`);
  return 0;
}

async function status(p: Parsed, out: Out, app?: App): Promise<number> {
  const folder = folderOf(p);
  const config = loadConfig(folder);
  app ??= localApp(config, folder);
  const rows = [];
  for (const grant of app.grants.values()) {
    if (p.flags.blyg && grant.blyg.name !== p.flags.blyg) continue;
    const s = grant.status();
    const studio = await checkStudio(grant.blyg.origin, app.fetch).catch(e => ({ ok: false as const, reason: String(e) }));
    rows.push({ ...s, studio });
  }
  if (p.flags.json) out.log(JSON.stringify({ coauthor: health().version, folder, state: stateDir('local'), grants: rows }));
  else {
    out.log(`coauthor ${health().version} (local) · folder ${folder} · state ${stateDir('local')}`);
    for (const r of rows) {
      const st = r.studio as { ok: boolean; version?: string; reason?: string };
      out.log(`${r.blyg}: ${r.status}${r.grantExpires ? `, grant ends ${r.grantExpires}` : ''}${r.warning ? ` (${r.warning})` : ''}; studio ${st.ok ? (st.version ?? 'ok') : `not usable: ${st.reason}`}`);
    }
  }
  return rows.every(r => r.status === 'granted') ? 0 : 1;
}

function inbox(p: Parsed, out: Out): number {
  const entries = listInbox(folderOf(p));
  if (p.flags.json) out.log(JSON.stringify(entries));
  else out.log(entries.length ? entries.join('\n') : 'The inbox is empty.');
  return 0;
}

/** The consent flow: listens on the loopback callback only until the studio redirects back. */
async function grant(p: Parsed, out: Out): Promise<number> {
  const folder = folderOf(p);
  const config = loadConfig(folder);
  const app = localApp(config, folder);
  const g = app.grants.get(chooseBlyg(config, str(p.flags.blyg)).name)!;
  const studio = await checkStudio(g.blyg.origin, app.fetch);
  if (!studio.ok) { out.err(`studio not supported: ${studio.reason}`); return 1; }
  const url = await g.authorizationUrl();
  return await new Promise<number>(done => {
    const server = createServer(async (req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.headers.host !== `127.0.0.1:${LOCAL_PORT}` || u.pathname !== '/oauth/callback' || !g.hasPending(u.searchParams.get('state') ?? '')) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      let code = 1;
      try {
        const s = await g.complete(u.searchParams);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(connectedPage({ name: g.blyg.name, origin: g.blyg.origin, studio }, s));
        out.log(`granted on ${s.blyg}: ${s.scope.join(' ')}; ends ${s.grantExpires ?? 'unknown'}`);
        code = 0;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(problemPage('Authorization failed', message));
        out.err(`authorization failed: ${message}`);
      }
      clearTimeout(timer);
      server.close();
      done(code);
    });
    const timer = setTimeout(() => { out.err('no answer from the studio within 10 minutes; run `coauthor grant` again'); server.close(); done(1); }, 10 * 60_000);
    server.on('error', e => { clearTimeout(timer); out.err(`cannot listen on 127.0.0.1:${LOCAL_PORT} (${e.message}); is \`coauthor ui\` running? Stop it first`); done(1); });
    server.listen(LOCAL_PORT, '127.0.0.1', () => {
      out.log(`Opening the consent page for ${g.blyg.name}. If no browser opens, visit:\n${url}`);
      spawn('open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    });
  });
}

export async function main(argv: string[], out: Out = stdio): Promise<number> {
  let p: Parsed;
  try {
    p = parseArgs(argv);
    if (p.flags.help || p.command === 'help') { out.log(USAGE); return 0; }
    switch (p.command) {
      case 'ui':
        serve('local', folderOf(p));
        return -1; // keeps running until Ctrl-C
      case 'run': return await run(p, out);
      case 'status': return await status(p, out);
      case 'inbox': return inbox(p, out);
      case 'grant': return await grant(p, out);
      case 'schedule': return schedule(p, out);
      default: throw new UsageError(`unknown command ${p.command}`);
    }
  } catch (e) {
    if (e instanceof UsageError) { out.err(`${e.message}\n\n${USAGE}`); return 2; }
    out.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

// Exported for tests.
export { run as runCommand, status as statusCommand };

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exit(code);
}
