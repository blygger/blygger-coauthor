// The blyg folder's coauthor.json (docs/design.md §3.1). The agent reads it and never
// writes it. Key values are not here: `key` fields name environment variables on the host.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDigest, type DigestConfig } from './digest.ts';
import { checkSchedule } from './schedule.ts';

/** One blyg coauthor writes for (docs/design.md §3.5). Each is a venue with its own
 *  grant, house style and examples; `voice` is whose voice it writes in, which is the
 *  byline's. */
export type BlygConfig = {
  name: string;
  origin: string;
  api: string;
  /** Folder in the blyg folder holding this blyg's house.md and examples/. Default `blygs/<name>`. */
  folder?: string;
  /** Voice file or files, relative to the blyg folder, read in order. Default
   *  `voice/voice.md`. A list leaves room for more than one kind of voice description
   *  (for example a style guide and a soul.md) without choosing a model of style yet. */
  voice?: string | string[];
  /** Whose byline its drafts carry: the owner's (draft-only grant) until multi-author M5. */
  byline?: 'owner' | 'agent';
};
/** `provider` is `anthropic` (needs `key`), `exe-gateway` (exe.dev VMs, no key; optional
 *  `baseUrl`) or `claude-code` (local mode only). */
export type ModelConfig = { provider: string; model: string; key?: string; baseUrl?: string };
export type Config = {
  agent: { host: string; reference?: string };
  blygs: BlygConfig[];
  /** One model per function: `write`, `copyedit`, `chat`. A missing function falls back to `write`. */
  models: Record<string, ModelConfig>;
  /** Local mode's models, overriding `models` there (design §3.4), e.g. the claude-code provider. */
  local?: { models?: Record<string, ModelConfig> };
  copyedit?: { defaultMode?: 'suggest' | 'auto' };
  notify?: { channel?: string };
  /** Recurring digests of the owner's posts (design §15). */
  digests?: DigestConfig[];
  /** The daily cost circuit breaker (exe.dev policy 7). Default $5 a day. */
  budget?: { dailyUsd?: number };
};

export function loadConfig(folder = process.env.BLYG_FOLDER ?? ''): Config {
  if (!folder) throw new Error('BLYG_FOLDER is not set');
  const config = JSON.parse(readFileSync(join(folder, 'coauthor.json'), 'utf8')) as Config;
  if (!config.agent?.host || !Array.isArray(config.blygs) || config.blygs.length === 0) {
    throw new Error('coauthor.json needs agent.host and at least one blyg');
  }
  const names = new Set<string>();
  for (const blyg of config.blygs) {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(blyg.name)) throw new Error(`blyg name "${blyg.name}" must be lowercase letters, digits and hyphens`);
    if (names.has(blyg.name)) throw new Error(`blyg ${blyg.name} is listed twice`);
    names.add(blyg.name);
    if (!/^https:\/\/.+\/$/.test(blyg.origin)) throw new Error(`blyg ${blyg.name}: origin must be an https URL ending in /`);
    if (blyg.byline === 'agent') throw new Error(`blyg ${blyg.name}: an agent byline needs multi-author (M5); use "owner"`);
    const paths = [blyg.folder, ...(Array.isArray(blyg.voice) ? blyg.voice : [blyg.voice])];
    for (const value of paths) {
      if (value !== undefined && (value.startsWith('/') || value.split('/').includes('..'))) throw new Error(`blyg ${blyg.name}: ${value === blyg.folder ? 'folder' : 'voice'} must stay inside the blyg folder`);
    }
  }
  const seen = new Set<string>();
  for (const d of config.digests ?? []) {
    const problem = checkDigest(d, config.blygs.map(b => b.name)) ?? checkSchedule(d.schedule);
    if (problem) throw new Error(`coauthor.json digests: ${problem}`);
    if (seen.has(d.name)) throw new Error(`coauthor.json digests: ${d.name} is listed twice`);
    seen.add(d.name);
  }
  return config;
}

/** Where a blyg's conventions live, relative to the blyg folder. */
export function venue(blyg: BlygConfig): { folder: string; house: string; examples: string; voice: string[]; byline: 'owner' | 'agent' } {
  const folder = blyg.folder ?? `blygs/${blyg.name}`;
  const voice = blyg.voice === undefined ? ['voice/voice.md'] : Array.isArray(blyg.voice) ? blyg.voice : [blyg.voice];
  return { folder, house: `${folder}/house.md`, examples: `${folder}/examples`, voice, byline: blyg.byline ?? 'owner' };
}

/** The model for one function, in the given mode; a missing function falls back to `write`. */
export function modelFor(config: Config, fn: string, mode: 'host' | 'local'): ModelConfig {
  const table = mode === 'local' ? { ...config.models, ...(config.local?.models ?? {}) } : config.models;
  const spec = table[fn] ?? table.write;
  if (!spec) throw new Error(`coauthor.json names no model for "${fn}" (and no "write" model to fall back on)`);
  return spec;
}

/** A job names its blyg; with exactly one configured, the name may be left out. */
export function chooseBlyg(config: Config, name?: string): BlygConfig {
  if (name) return findBlyg(config, name);
  if (config.blygs.length === 1) return config.blygs[0];
  throw new Error(`this coauthor writes for ${config.blygs.length} blygs; name one (${config.blygs.map(b => b.name).join(', ')})`);
}

export function findBlyg(config: Config, name: string): BlygConfig {
  const blyg = config.blygs.find(b => b.name === name);
  if (!blyg) throw new Error(`no blyg named ${name} in coauthor.json`);
  return blyg;
}
