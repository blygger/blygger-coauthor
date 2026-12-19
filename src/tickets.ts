// Tickets: units of work in a queue, run one at a time by a worker. A ticket names exactly
// one blyg (design §3.5) and one job kind, records who asked, and keeps a short log the
// owner can read while it runs. The chat is a front end that makes tickets; other callers
// (REST, MCP, the CLI) will make the same tickets later (C2, C4).
import { randomBytes } from 'node:crypto';
import type { JsonStore } from './store.ts';
import type { JobResult } from './jobs.ts';

export type TicketKind = 'copyedit' | 'write' | 'inbox' | 'digest';
export type TicketStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type TicketInput =
  | { kind: 'copyedit'; itemId: string; mode: 'suggest' | 'auto' }
  | { kind: 'write'; prompt: string; notes?: string; postKind?: 'fragment' | 'thread' }
  | { kind: 'inbox'; name: string; instructions: string }
  | { kind: 'digest'; name: string; period: { start: number; end: number }; dryRun?: boolean };

export type Ticket = {
  id: string;
  blyg: string;
  input: TicketInput;
  title: string;
  status: TicketStatus;
  caller: string;
  createdAt: string;
  updatedAt: string;
  log: Array<{ at: string; text: string }>;
  result?: JobResult;
  error?: string;
  cost?: number;
};

export const newId = () => `t-${randomBytes(4).toString('hex')}`;

export function titleFor(input: TicketInput): string {
  if (input.kind === 'copyedit') return `Copyedit ${input.itemId} (${input.mode})`;
  if (input.kind === 'inbox') return `Inbox ${input.name}`;
  if (input.kind === 'digest') return `Digest ${input.name} to ${new Date(input.period.end).toISOString().slice(0, 16).replace('T', ' ')} UTC${input.dryRun ? ' (dry run)' : ''}`;
  const p = input.prompt.replace(/\s+/g, ' ').trim();
  return `Write: ${p.length > 60 ? p.slice(0, 57) + '…' : p}`;
}

export class TicketQueue {
  private listeners = new Set<() => void>();
  private store: JsonStore<Ticket[]>;
  private now: () => number;
  constructor(store: JsonStore<Ticket[]>, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  all(): Ticket[] {
    return this.store.read() ?? [];
  }
  get(id: string): Ticket | undefined {
    return this.all().find(t => t.id === id);
  }
  private save(tickets: Ticket[]) {
    // Keep the newest 200; older finished tickets fall off. The ledger (C7) is separate.
    const live = tickets.filter(t => t.status === 'queued' || t.status === 'running');
    const done = tickets.filter(t => !live.includes(t)).slice(-Math.max(0, 200 - live.length));
    this.store.write([...done, ...live].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    for (const l of this.listeners) l();
  }
  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  add(blyg: string, input: TicketInput, caller: string): Ticket {
    const at = new Date(this.now()).toISOString();
    const ticket: Ticket = { id: newId(), blyg, input, title: titleFor(input), status: 'queued', caller, createdAt: at, updatedAt: at, log: [] };
    this.save([...this.all(), ticket]);
    return ticket;
  }

  update(id: string, change: (t: Ticket) => void): Ticket | undefined {
    const tickets = this.all();
    const t = tickets.find(x => x.id === id);
    if (!t) return undefined;
    change(t);
    t.updatedAt = new Date(this.now()).toISOString();
    this.save(tickets);
    return t;
  }

  log(id: string, text: string) {
    this.update(id, t => t.log.push({ at: new Date(this.now()).toISOString(), text }));
  }

  cancel(id: string): Ticket | undefined {
    const t = this.get(id);
    if (!t || t.status !== 'queued') return t;
    return this.update(id, x => { x.status = 'cancelled'; });
  }

  nextQueued(): Ticket | undefined {
    return this.all().find(t => t.status === 'queued');
  }

  /** On start-up, a ticket left running by a crash or restart is failed, not rerun: a
   *  half-finished job may already have written, and the owner decides whether to retry. */
  recover() {
    for (const t of this.all().filter(t => t.status === 'running')) {
      this.update(t.id, x => { x.status = 'failed'; x.error = 'coauthor restarted while this ticket was running; check the item, then ask again'; });
    }
  }
}

/** Runs queued tickets one at a time. `run` does the job and returns its result. */
export class Worker {
  private busy = false;
  private timer?: NodeJS.Timeout;
  private queue: TicketQueue;
  private run: (t: Ticket, log: (s: string) => void) => Promise<{ result: JobResult; cost: number }>;
  constructor(queue: TicketQueue, run: (t: Ticket, log: (s: string) => void) => Promise<{ result: JobResult; cost: number }>) {
    this.queue = queue;
    this.run = run;
  }

  start(everyMs = 5000) {
    this.queue.recover();
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref();
    void this.tick();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Runs every queued ticket in order; safe to call at any time. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let t = this.queue.nextQueued(); t; t = this.queue.nextQueued()) {
        const id = t.id;
        this.queue.update(id, x => { x.status = 'running'; });
        try {
          const { result, cost } = await this.run(t, s => this.queue.log(id, s));
          this.queue.update(id, x => { x.status = 'done'; x.result = result; x.cost = cost; });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.queue.update(id, x => { x.status = 'failed'; x.error = message; });
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
