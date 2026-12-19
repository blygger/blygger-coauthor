// The coauthor runtime: one per process, shared by host and local mode. It owns the
// ticket queue and its worker, builds each job's context, and answers the chat.
import type { Config } from './config.ts';
import { chooseBlyg, findBlyg, modelFor } from './config.ts';
import type { Grant } from './oauth.ts';
import { BlygClient, itemIdFrom } from './blyg.ts';
import { FactsCache, loadHouse, loadVoice, systemPrompt } from './context.ts';
import { runCopyedit, runWrite, type JobContext } from './jobs.ts';
import { listInbox, runInbox } from './inbox.ts';
import { CostBreaker, makeProvider, metered, type Provider } from './model.ts';
import { JsonStore } from './store.ts';
import { TicketQueue, Worker, type Ticket, type TicketInput } from './tickets.ts';
import { checkStudio } from './studio.ts';
import { digestItemIds, dueDigests, periodKey, runDigest, type DigestConfig, type DigestState } from './digest.ts';
import { latestPeriod } from './schedule.ts';

export type ChatMessage = { at: string; role: 'owner' | 'coauthor'; text: string; ticketId?: string };

export type CoauthorOptions = {
  config: Config;
  grants: Map<string, Grant>;
  folder: string;
  dataDir: string;
  mode: 'host' | 'local';
  fetch?: typeof fetch;
  /** Overrides makeProvider, for tests. */
  providerFor?: (fn: string) => Provider;
  now?: () => number;
};

const HELP = [
  'What coauthor can do here:',
  '• /write <what the post is about> — a new draft. Put notes on the following lines. Add --thread or --fragment to choose the kind.',
  '• /copyedit <item id or URL> — corrections applied, rephrasings left as suggestions. Add auto to make the rephrasings too, disclosed as generated.',
  '• /inbox — what is waiting in the blyg folder\'s inbox. /inbox <entry> <instructions> — polish that draft into a studio draft, images uploaded.',
  '• /digest [name] [dry] — draft the latest period\'s digest now (scheduled digests also run on their own). dry lists what it would cover, with no model call.',
  '• /tickets — the queue. /cancel <ticket id> — cancel a queued ticket.',
  '• /context — what coauthor knows about this blyg. /use <blyg> — switch blyg.',
  'Or just say what you want. coauthor turns requests into tickets and answers questions. It never publishes, except a digest configured with publish: true.',
].join('\n');

const nullable = (s: Record<string, unknown>) => ({ anyOf: [s, { type: 'null' }] });
const ROUTER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'reply', 'kind', 'itemId', 'mode', 'prompt', 'notes', 'postKind', 'inboxEntry'],
  properties: {
    action: { type: 'string', enum: ['ticket', 'reply'] },
    reply: { type: 'string' },
    kind: nullable({ type: 'string', enum: ['copyedit', 'write', 'inbox'] }),
    inboxEntry: nullable({ type: 'string' }),
    itemId: nullable({ type: 'string' }),
    mode: nullable({ type: 'string', enum: ['suggest', 'auto'] }),
    prompt: nullable({ type: 'string' }),
    notes: nullable({ type: 'string' }),
    postKind: nullable({ type: 'string', enum: ['fragment', 'thread'] }),
  },
};

export class Coauthor {
  readonly queue: TicketQueue;
  readonly worker: Worker;
  private facts = new FactsCache();
  private chat: JsonStore<ChatMessage[]>;
  private breaker: CostBreaker;
  private digests: JsonStore<DigestState>;
  private ticker?: NodeJS.Timeout;
  current: string;

  readonly opts: CoauthorOptions;
  constructor(opts: CoauthorOptions) {
    this.opts = opts;
    this.queue = new TicketQueue(new JsonStore(opts.dataDir, 'tickets.json'), opts.now);
    this.chat = new JsonStore(opts.dataDir, 'chat.json');
    this.breaker = new CostBreaker(new JsonStore(opts.dataDir, 'costs.json'), opts.config.budget?.dailyUsd ?? 5, opts.now);
    this.digests = new JsonStore(opts.dataDir, 'digests.json');
    this.current = opts.config.blygs[0].name;
    this.worker = new Worker(this.queue, (t, log) => this.runTicket(t, log));
  }

  private now() { return new Date((this.opts.now ?? Date.now)()).toISOString(); }

  client(name: string): BlygClient {
    const grant = this.opts.grants.get(name);
    if (!grant) throw new Error(`no blyg named ${name}`);
    return new BlygClient(grant.blyg, () => grant.accessToken(), this.opts.fetch);
  }

  provider(fn: string): Provider {
    const p = this.opts.providerFor ? this.opts.providerFor(fn) : makeProvider(modelFor(this.opts.config, fn, this.opts.mode), this.opts.mode);
    return metered(p, this.breaker);
  }

  budget() {
    return { dailyUsd: this.breaker.dailyUsd, spentToday: Math.round(this.breaker.spentToday() * 10000) / 10000 };
  }

  /** What a job knows: the blyg's facts, voice and house style; the model only when one is needed. */
  private async knowledge(blygName: string) {
    const blyg = findBlyg(this.opts.config, blygName);
    const client = this.client(blygName);
    const facts = await this.facts.get(client);
    return { client, facts, voice: loadVoice(this.opts.folder, blyg), house: loadHouse(this.opts.folder, blyg) };
  }

  private async context(blygName: string, fn: string, log: (s: string) => void): Promise<JobContext> {
    const k = await this.knowledge(blygName);
    return { ...k, provider: this.provider(fn), log };
  }

  /** Runs one job to completion: the studio check, the context, the job. Used by the
   *  ticket worker and by the one-shot command (`coauthor run`). */
  async runJob(blyg: string, input: TicketInput, log: (s: string) => void): Promise<{ result: import('./jobs.ts').JobResult; cost: number }> {
    // The studio contract (design §3.2): refuse a node older than this release supports.
    const studio = await checkStudio(findBlyg(this.opts.config, blyg).origin, this.opts.fetch);
    if (!studio.ok) throw new Error(studio.reason);
    const before = this.breaker.spentToday();
    const ctx = await this.context(blyg, input.kind, log);
    log(`context: ${ctx.facts.title}, studio ${ctx.facts.studio ?? 'unknown'}, ${ctx.voice.length ? `voice from ${ctx.voice.map(v => v.path).join(', ')}` : 'default voice (no voice file yet)'}, model ${ctx.provider.model}`);
    let result: import('./jobs.ts').JobResult;
    if (input.kind === 'copyedit') result = await runCopyedit(ctx, { itemId: input.itemId, mode: input.mode });
    else if (input.kind === 'inbox') result = await runInbox({ ...ctx, folder: this.opts.folder, pull: this.opts.mode === 'host' }, { name: input.name, instructions: input.instructions });
    else if (input.kind === 'digest') {
      const cfg = this.digestConfig(input.name);
      const sources = (cfg.sources ?? [cfg.blyg]).map(name => ({ name, client: this.client(name) }));
      const run = await runDigest(ctx, { cfg, sources, period: input.period, exclude: digestItemIds(this.digestState()), dryRun: input.dryRun });
      if (run.result.itemId) this.recordDigest(cfg.name, input.period, run.result.itemId);
      result = run.result;
    } else result = await runWrite(ctx, { prompt: input.prompt, notes: input.notes, kind: input.postKind });
    return { result, cost: this.breaker.spentToday() - before };
  }

  /** Runs a job now, outside the worker, and records it as a ticket so the web UI's
   *  queue shows it. Throws on failure, after recording it. */
  async runNow(blyg: string, input: TicketInput, caller: string, onLog: (s: string) => void = () => {}): Promise<Ticket> {
    findBlyg(this.opts.config, blyg);
    const t = this.queue.add(blyg, input, caller);
    this.queue.update(t.id, x => { x.status = 'running'; });
    try {
      const { result, cost } = await this.runJob(blyg, input, s => { this.queue.log(t.id, s); onLog(s); });
      return this.queue.update(t.id, x => { x.status = 'done'; x.result = result; x.cost = cost; })!;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.queue.update(t.id, x => { x.status = 'failed'; x.error = message; });
      throw e;
    }
  }

  private async runTicket(t: Ticket, log: (s: string) => void) {
    const out = await this.runJob(t.blyg, t.input, log);
    this.say(this.report(t, out.result), t.id);
    return out;
  }

  // ── digests ─────────────────────────────────────────────────────────────────────
  digestConfig(name?: string): DigestConfig {
    const all = this.opts.config.digests ?? [];
    if (!all.length) throw new Error('coauthor.json names no digests');
    const cfg = name ? all.find(d => d.name === name) : all.length === 1 ? all[0] : undefined;
    if (!cfg) throw new Error(name ? `no digest named ${name} (${all.map(d => d.name).join(', ')})` : `name a digest: ${all.map(d => d.name).join(', ')}`);
    return cfg;
  }
  digestState(): DigestState {
    return this.digests.read() ?? {};
  }
  /** The ticket input for a digest's latest period as of `now`. */
  digestInput(name?: string, dryRun = false, now = (this.opts.now ?? Date.now)()): { blyg: string; input: Extract<TicketInput, { kind: 'digest' }> } {
    const cfg = this.digestConfig(name);
    return { blyg: cfg.blyg, input: { kind: 'digest', name: cfg.name, period: latestPeriod(cfg.schedule, now), ...(dryRun ? { dryRun: true } : {}) } };
  }
  private markDigest(name: string, key: string) {
    const all = this.digestState();
    all[name] = { ...all[name], lastPeriod: key };
    this.digests.write(all);
  }
  private recordDigest(name: string, period: { end: number }, itemId: string) {
    const all = this.digestState();
    const prev = all[name] ?? {};
    all[name] = { lastPeriod: periodKey(period), runs: [...(prev.runs ?? []), { period: periodKey(period), itemId, at: new Date((this.opts.now ?? Date.now)()).toISOString() }].slice(-100) };
    this.digests.write(all);
  }
  /** Digests due now: marked as attempted, so a failed run is not retried by the clock
   *  (the owner reruns it with /digest or `coauthor run digest`). */
  claimDue(now = (this.opts.now ?? Date.now)()) {
    const due = dueDigests(this.opts.config.digests ?? [], this.digestState(), now);
    for (const d of due) this.markDigest(d.cfg.name, d.key);
    return due;
  }
  /** Host mode: queue each due digest as a ticket. */
  scheduleTick(now = (this.opts.now ?? Date.now)()): Ticket[] {
    const queued = this.claimDue(now).map(d => this.queue.add(d.cfg.blyg, { kind: 'digest', name: d.cfg.name, period: d.period }, 'schedule'));
    for (const t of queued) this.say(`Scheduled: queued ${t.id}, ${t.title}.`, t.id);
    if (queued.length) void this.worker.tick();
    return queued;
  }
  startScheduler(everyMs = 5 * 60_000) {
    if (!this.opts.config.digests?.length) return;
    this.scheduleTick();
    this.ticker = setInterval(() => { try { this.scheduleTick(); } catch (e) { console.error('digest schedule', e); } }, everyMs);
    this.ticker.unref();
  }
  stopScheduler() {
    if (this.ticker) clearInterval(this.ticker);
  }

  private report(t: Ticket, r: import('./jobs.ts').JobResult): string {
    const lines = [`${t.id} done. ${r.summary}`.trim()];
    if (!r.itemId) { lines.push(t.input.kind === 'digest' && t.input.dryRun ? '' : 'No draft written.'); return lines.filter(Boolean).join('\n'); }
    if (t.input.kind !== 'copyedit') lines.push(`Draft: ${r.url}`);
    else lines.push(r.changed ? `Edited: ${r.url}` : 'No changes were needed.');
    if (r.questions?.length) lines.push(`Questions left in the draft: ${r.questions.length}.`);
    if (r.suggestions?.length) lines.push(`Suggestions: ${r.suggestions.length}.`);
    lines.push(r.published ? `Published v${r.published.version}: ${r.published.url}` : 'Nothing was published.');
    return lines.join('\n');
  }

  // ── chat ────────────────────────────────────────────────────────────────────────
  history(): ChatMessage[] {
    return this.chat.read() ?? [];
  }
  private say(text: string, ticketId?: string): ChatMessage {
    const msg: ChatMessage = { at: this.now(), role: 'coauthor', text, ...(ticketId ? { ticketId } : {}) };
    this.chat.write([...this.history(), msg].slice(-300));
    return msg;
  }
  private heard(text: string) {
    this.chat.write([...this.history(), { at: this.now(), role: 'owner' as const, text }].slice(-300));
  }

  private enqueue(input: TicketInput, caller: string): ChatMessage {
    const t = this.queue.add(this.current, input, caller);
    void this.worker.tick();
    return this.say(`Queued ${t.id}: ${t.title} on ${this.current}.`, t.id);
  }

  /** Handles one chat message from the owner and returns coauthor's replies. */
  async message(text: string, caller = 'owner'): Promise<ChatMessage[]> {
    const trimmed = text.trim();
    if (!trimmed) return [];
    this.heard(trimmed);
    const count = this.history().length;
    try {
      if (trimmed.startsWith('/')) await this.command(trimmed, caller);
      else await this.route(trimmed, caller);
    } catch (e) {
      this.say(`Could not do that: ${e instanceof Error ? e.message : String(e)}`);
    }
    return this.history().slice(count);
  }

  private async command(text: string, caller: string) {
    const [head, ...lines] = text.split('\n');
    const [cmd, ...words] = head.trim().split(/\s+/);
    const rest = words.join(' ');
    switch (cmd.toLowerCase()) {
      case '/help':
        this.say(HELP);
        return;
      case '/tickets': {
        const ts = this.queue.all().slice(-10).reverse();
        this.say(ts.length ? ts.map(t => `${t.id}  ${t.status.padEnd(9)} ${t.title}`).join('\n') : 'No tickets yet.');
        return;
      }
      case '/cancel': {
        const t = this.queue.cancel(rest.trim());
        this.say(!t ? `No ticket ${rest}.` : t.status === 'cancelled' ? `Cancelled ${t.id}.` : `${t.id} is ${t.status}; only queued tickets can be cancelled.`);
        return;
      }
      case '/use': {
        const blyg = chooseBlyg(this.opts.config, rest.trim() || undefined);
        this.current = blyg.name;
        this.say(`Now working on ${blyg.name} (${blyg.origin}).`);
        return;
      }
      case '/context': {
        const ctx = await this.knowledge(this.current);
        const f = ctx.facts;
        this.say([
          `${f.title} — ${f.origin}`,
          `Studio ${f.studio ?? 'unknown'}${f.contractVersion ? `, contract ${f.contractVersion}` : ''}.`,
          this.opts.grants.get(this.current)?.status().status === 'granted'
            ? `Connected: ${f.scopes.join(' ') || 'scopes unknown'}; ${f.operations.length} API operations available.`
            : 'Not connected yet: coauthor cannot read drafts or write here until you connect it on the connections page.',
          `Voice: ${ctx.voice.length ? ctx.voice.map(v => v.path).join(', ') : 'none yet (default voice)'}. House style: ${ctx.house ? 'yes' : 'none'}.`,
          `Recent items known: ${f.recent.length}. Budget: $${this.budget().spentToday.toFixed(2)} of $${this.budget().dailyUsd.toFixed(2)} today.`,
        ].join('\n'));
        return;
      }
      case '/copyedit': {
        const target = words.find(w => w !== 'auto' && w !== 'suggest') ?? '';
        const itemId = itemIdFrom(target);
        if (!itemId) { this.say('Which item? Give its id or its URL: /copyedit <id> [auto]'); return; }
        const mode = words.includes('auto') ? 'auto' : (this.opts.config.copyedit?.defaultMode ?? 'suggest');
        this.enqueue({ kind: 'copyedit', itemId, mode }, caller);
        return;
      }
      case '/inbox': {
        const [name, ...instr] = words;
        if (!name) {
          const have = listInbox(this.opts.folder);
          this.say(have.length ? `In the inbox:\n${have.map(n => `• ${n}`).join('\n')}\n/inbox <entry> <instructions> turns one into a draft.` : 'The inbox is empty (as of the last pull of the blyg folder).');
          return;
        }
        const instructions = [instr.join(' '), ...lines].join('\n').trim() || 'Copyedit and polish it into a post.';
        this.enqueue({ kind: 'inbox', name, instructions }, caller);
        return;
      }
      case '/digest': {
        const dry = words.includes('dry');
        const name = words.find(w => w !== 'dry');
        const { blyg, input } = this.digestInput(name, dry);
        const t = this.queue.add(blyg, input, caller);
        void this.worker.tick();
        this.say(`Queued ${t.id}: ${t.title} on ${blyg}.`, t.id);
        return;
      }
      case '/write': {
        let postKind: 'fragment' | 'thread' | undefined;
        const ws = words.filter(w => {
          if (w === '--thread' || w === '--fragment') { postKind = w.slice(2) as 'thread' | 'fragment'; return false; }
          return true;
        });
        const prompt = ws.join(' ').trim();
        if (!prompt) { this.say('What should the post be about? /write <prompt>, with notes on the following lines.'); return; }
        const notes = lines.join('\n').trim() || undefined;
        this.enqueue({ kind: 'write', prompt, notes, postKind }, caller);
        return;
      }
      default:
        this.say(`Unknown command ${cmd}. /help lists them.`);
    }
  }

  /** Free text: the chat model decides whether it is a request for work or a question. */
  private async route(text: string, caller: string) {
    const ctx = await this.context(this.current, 'chat', () => {});
    const recent = this.history().slice(-12).map(m => `${m.role}: ${m.text}`).join('\n');
    const tickets = this.queue.all().slice(-5).map(t => `${t.id} ${t.status} ${t.title}${t.error ? ` (${t.error})` : ''}`).join('\n');
    const out = await ctx.provider.complete({
      system: systemPrompt({ ...ctx, job: 'chat' }),
      prompt: `Recent conversation:\n${recent}\n\nRecent tickets:\n${tickets || 'none'}\n\nInbox entries:\n${listInbox(this.opts.folder).join('\n') || 'none'}\n\nThe owner's latest message:\n${text}`,
      schema: ROUTER_SCHEMA,
      effort: 'low',
      maxTokens: 8000,
    });
    const a = out.json as { action: string; reply: string; kind: string | null; itemId: string | null; mode: string | null; prompt: string | null; notes: string | null; postKind: string | null; inboxEntry: string | null };
    if (a.action === 'ticket' && a.kind === 'inbox') {
      const name = a.inboxEntry?.trim();
      if (!name || !listInbox(this.opts.folder).includes(name)) { this.say(a.reply || 'Which inbox entry? /inbox lists them.'); return; }
      if (a.reply) this.say(a.reply);
      this.enqueue({ kind: 'inbox', name, instructions: a.prompt?.trim() || text }, caller);
      return;
    }
    if (a.action === 'ticket' && a.kind === 'copyedit') {
      const itemId = itemIdFrom(a.itemId ?? '');
      if (!itemId) { this.say(a.reply || 'Which item should I copyedit? Give its id or URL.'); return; }
      if (a.reply) this.say(a.reply);
      this.enqueue({ kind: 'copyedit', itemId, mode: a.mode === 'auto' ? 'auto' : 'suggest' }, caller);
      return;
    }
    if (a.action === 'ticket' && a.kind === 'write' && a.prompt?.trim()) {
      if (a.reply) this.say(a.reply);
      this.enqueue({ kind: 'write', prompt: a.prompt.trim(), notes: a.notes?.trim() || undefined, postKind: a.postKind === 'fragment' || a.postKind === 'thread' ? a.postKind : undefined }, caller);
      return;
    }
    this.say(a.reply || 'I did not follow that. /help lists what I can do.');
  }
}
