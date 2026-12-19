// Model providers (docs/design.md §5). One interface: a system prompt and a user message
// in, text (or JSON matching a schema) out, with the model that actually answered and the
// tokens it used. Jobs never see a provider's own types.
//
// - `anthropic`: the official SDK, streaming, adaptive thinking, and the server-side
//   refusal fallback ("default" routing) for current models.
// - `exe-gateway`: the same adapter pointed at exe.dev's LLM gateway
//   (https://llm.int.exe.xyz), which any VM on the account reaches with no API key; it
//   bills the account's Shelley credits at 1.10x list price (measured 2026-12-19).
// - `claude-code` (local mode only): one headless `claude -p` call per step on the owner's
//   own plan, with no tools and no MCP servers, in an empty working directory.
// - `fake`: scripted answers, for tests.
import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonStore } from './store.ts';

export type JsonSchema = Record<string, unknown>;
export type CompletionRequest = {
  system: string;
  prompt: string;
  /** When set, the answer is JSON matching this schema, returned parsed in `json`. */
  schema?: JsonSchema;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high';
};
export type Completion = {
  text: string;
  json?: unknown;
  model: string;
  usage: { input: number; output: number };
  /** Multiplies the list price when the provider charges more (exe-gateway: 1.10). */
  costFactor?: number;
};
export interface Provider {
  readonly name: string;
  readonly model: string;
  complete(req: CompletionRequest): Promise<Completion>;
}

export class ModelError extends Error {}

/** Dollars per million tokens (input, output), for the circuit breaker. Unknown models
 *  are charged at the dearest listed rate, so an unlisted model cannot slip the cap. */
const PRICES: Record<string, [number, number]> = {
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-fable-5-2': [8, 40],
};
export function costOf(model: string, usage: { input: number; output: number }): number {
  const [i, o] = PRICES[model] ?? [8, 40];
  return (usage.input * i + usage.output * o) / 1e6;
}

/** The daily cost circuit breaker (exe.dev policy 7). Spend is kept per UTC day; once the
 *  day's spend reaches the cap, every further model call is refused until midnight UTC. */
export class CostBreaker {
  private store: JsonStore<Record<string, number>>;
  readonly dailyUsd: number;
  private now: () => number;
  constructor(store: JsonStore<Record<string, number>>, dailyUsd: number, now: () => number = Date.now) {
    this.store = store;
    this.dailyUsd = dailyUsd;
    this.now = now;
  }
  private day() { return new Date(this.now()).toISOString().slice(0, 10); }
  spentToday(): number { return this.store.read()?.[this.day()] ?? 0; }
  check(): void {
    if (this.spentToday() >= this.dailyUsd) throw new ModelError(`daily model budget of $${this.dailyUsd.toFixed(2)} is spent; calls resume after midnight UTC`);
  }
  record(model: string, usage: { input: number; output: number }, factor = 1): number {
    const cost = costOf(model, usage) * factor;
    const all = this.store.read() ?? {};
    const day = this.day();
    // Keep a fortnight of history; it is a ledger, not an archive.
    const kept = Object.fromEntries(Object.entries(all).filter(([d]) => d >= new Date(this.now() - 14 * 86400_000).toISOString().slice(0, 10)));
    kept[day] = (kept[day] ?? 0) + cost;
    this.store.write(kept);
    return cost;
  }
}

/** Wraps a provider with the breaker: refuse before the call when the day is spent, and
 *  record what each call cost. */
export function metered(p: Provider, breaker: CostBreaker): Provider {
  return {
    name: p.name,
    model: p.model,
    async complete(req) {
      breaker.check();
      const out = await p.complete(req);
      breaker.record(out.model, out.usage, out.costFactor);
      return out;
    },
  };
}

function parseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new ModelError('the model did not return JSON');
  }
}

/** The exe.dev gateway's markup over Anthropic list price, measured 2026-12-19 from its
 *  `exedev-gateway-cost` header on Haiku, Sonnet and Opus 5.5 (streamed answers carry no
 *  header, so the breaker uses this factor). */
export const EXE_GATEWAY_FACTOR = 1.1;
export const EXE_GATEWAY_URL = 'https://llm.int.exe.xyz';

export class AnthropicProvider implements Provider {
  readonly name: string;
  private client: Anthropic;
  readonly model: string;
  readonly baseURL?: string;
  private costFactor: number;
  constructor(model: string, apiKey: string, opts: { baseURL?: string; name?: string; costFactor?: number } = {}) {
    this.model = model;
    this.name = opts.name ?? 'anthropic';
    this.baseURL = opts.baseURL;
    this.costFactor = opts.costFactor ?? 1;
    this.client = new Anthropic({ apiKey, ...(opts.baseURL ? { baseURL: opts.baseURL } : {}) });
  }
  async complete(req: CompletionRequest): Promise<Completion> {
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: req.maxTokens ?? 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: {
        effort: req.effort ?? 'medium',
        ...(req.schema ? { format: { type: 'json_schema', schema: req.schema } } : {}),
      },
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: req.prompt }],
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new ModelError(`the model declined${msg.stop_details && 'category' in msg.stop_details && msg.stop_details.category ? ` (${msg.stop_details.category})` : ''}`);
    if (msg.stop_reason === 'max_tokens') throw new ModelError('the answer was cut off at the token limit');
    const text = msg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('');
    const usage = { input: msg.usage.input_tokens + (msg.usage.cache_creation_input_tokens ?? 0) + (msg.usage.cache_read_input_tokens ?? 0), output: msg.usage.output_tokens };
    return { text, json: req.schema ? parseJson(text) : undefined, model: msg.model, usage, costFactor: this.costFactor };
  }
}

/** Headless Claude Code on the owner's own login (local mode only, design §3.4, §5). */
export class ClaudeCodeProvider implements Provider {
  readonly name = 'claude-code';
  readonly model: string;
  private bin: string;
  constructor(model: string, bin = 'claude') {
    this.model = model;
    this.bin = bin;
  }
  complete(req: CompletionRequest): Promise<Completion> {
    const system = req.schema
      ? `${req.system}\n\nReply with a single JSON object and nothing else, matching this JSON Schema:\n${JSON.stringify(req.schema)}`
      : req.system;
    const cwd = mkdtempSync(join(tmpdir(), 'coauthor-cc-'));
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // bill the owner's plan, never a stray key
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, ['-p', '--output-format', 'json', '--model', this.model, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--system-prompt', system], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', d => (out += d));
      child.stderr.on('data', d => (err += d));
      child.on('error', e => { rmSync(cwd, { recursive: true, force: true }); reject(new ModelError(`claude did not start: ${e.message}`)); });
      child.on('close', code => {
        rmSync(cwd, { recursive: true, force: true });
        if (code !== 0) return reject(new ModelError(`claude exited ${code}: ${err.slice(0, 300)}`));
        try {
          const r = JSON.parse(out) as { result?: string; is_error?: boolean; modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number }>; usage?: { input_tokens?: number; output_tokens?: number } };
          if (r.is_error || typeof r.result !== 'string') return reject(new ModelError(`claude returned an error: ${String(r.result ?? '').slice(0, 300)}`));
          const model = Object.keys(r.modelUsage ?? {})[0] ?? this.model;
          const usage = { input: r.usage?.input_tokens ?? 0, output: r.usage?.output_tokens ?? 0 };
          resolve({ text: r.result, json: req.schema ? parseJson(r.result) : undefined, model, usage });
        } catch (e) {
          reject(e instanceof ModelError ? e : new ModelError(`could not read claude's answer: ${(e as Error).message}`));
        }
      });
      child.stdin.end(req.prompt);
    });
  }
}

/** Scripted answers for tests: each call takes the next answer, or computes one. */
export class FakeProvider implements Provider {
  readonly name = 'fake';
  readonly calls: CompletionRequest[] = [];
  readonly model: string;
  private answers: Array<unknown | ((req: CompletionRequest) => unknown)>;
  constructor(model: string, answers: Array<unknown | ((req: CompletionRequest) => unknown)>) {
    this.model = model;
    this.answers = answers;
  }
  async complete(req: CompletionRequest): Promise<Completion> {
    this.calls.push(req);
    if (!this.answers.length) throw new ModelError('fake provider has no more answers');
    const next = this.answers.shift();
    const value = typeof next === 'function' ? (next as (r: CompletionRequest) => unknown)(req) : next;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return { text, json: req.schema ? (typeof value === 'string' ? parseJson(value) : value) : undefined, model: this.model, usage: { input: 1000, output: 500 } };
  }
}

export type ProviderSpec = { provider: string; model: string; key?: string; baseUrl?: string };

/** Builds the provider for one function from coauthor.json. Keys are read from the
 *  environment variable the config names; `claude-code` is refused outside local mode. */
export function makeProvider(spec: ProviderSpec, mode: 'host' | 'local', env: NodeJS.ProcessEnv = process.env): Provider {
  if (spec.provider === 'anthropic') {
    const key = (spec.key && env[spec.key]) || env.ANTHROPIC_API_KEY;
    if (!key) throw new ModelError(`no API key: set ${spec.key ?? 'ANTHROPIC_API_KEY'} in the environment`);
    return new AnthropicProvider(spec.model, key);
  }
  if (spec.provider === 'exe-gateway') {
    // No key: exe.dev injects the credential at the network edge for VMs on the account.
    // The SDK insists on a key, so it sends a placeholder the gateway ignores.
    return new AnthropicProvider(spec.model, 'exe-gateway', { baseURL: spec.baseUrl ?? EXE_GATEWAY_URL, name: 'exe-gateway', costFactor: EXE_GATEWAY_FACTOR });
  }
  if (spec.provider === 'claude-code') {
    if (mode !== 'local') throw new ModelError('the claude-code provider runs only in local mode (it uses the owner\'s own login)');
    return new ClaudeCodeProvider(spec.model);
  }
  throw new ModelError(`unknown model provider "${spec.provider}"`);
}
