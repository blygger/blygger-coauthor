// Context awareness (docs/design.md §3.5): what coauthor knows about the blyg it is
// working on, assembled into one compact system prompt that goes with every model call.
//
// The layers, general to specific, and no later layer can switch off an earlier rule:
//   1. reference rules and syntax (this repository, prompts/), updated with the agent;
//   2. the blyg itself: its title, address, author, studio version, and what the grant
//      can do (read live from the manifest and GET /capabilities);
//   3. the voice (the byline's voice files), or a plain default when there is none;
//   4. the venue's house style;
//   5. recent published items, so links can use real ids;
//   6. the job's own instructions (prompts/jobs/<kind>.md) and the brief.
//
// Voice is deliberately open-ended: `voice` in coauthor.json may name one file or a list
// (e.g. voice.md plus a soul.md), and every non-empty one is included in order. A file
// whose only content is an HTML comment counts as empty, so a placeholder can document
// itself without shaping the output.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlygConfig } from './config.ts';
import { venue } from './config.ts';
import type { BlygClient, Item, Manifest } from './blyg.ts';

const PROMPTS = new URL('../prompts/', import.meta.url);
export const readPrompt = (name: string) => readFileSync(new URL(name, PROMPTS), 'utf8').trim();

/** Strips HTML comments; what is left decides whether the file says anything. */
export function meaningful(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '').trim();
}

export type VoiceSource = { path: string; text: string };

/** The voice files for a blyg, in order, skipping missing and empty ones. */
export function loadVoice(folder: string, blyg: BlygConfig): VoiceSource[] {
  const paths = venue(blyg).voice;
  const out: VoiceSource[] = [];
  for (const p of paths) {
    let text = '';
    try {
      text = meaningful(readFileSync(join(folder, p), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (text) out.push({ path: p, text });
  }
  return out;
}

export function loadHouse(folder: string, blyg: BlygConfig): string {
  try {
    return meaningful(readFileSync(join(folder, venue(blyg).house), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
}

export type BlygFacts = {
  name: string;
  origin: string;
  title: string;
  description?: string;
  author?: string;
  studio?: string;
  contractVersion?: string;
  scopes: string[];
  operations: string[];
  recent: Array<{ id: string; kind: string; title: string }>;
  fetchedAt: number;
};

/** A short label for an item: its leading heading, else its first words. */
export function itemTitle(md: string): string {
  const heading = /^#{1,6}\s+(.+)$/m.exec(md.trimStart().split('\n')[0] ?? '');
  const text = (heading?.[1] ?? md).replace(/\/\*[\s\S]*?\*\//g, '').replace(/!?\[\[[^\]]*\]\]/g, '').replace(/\[TK\][\s\S]*?\[\/TK\]/g, '').replace(/[#*_>`]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 77).trimEnd()}…` : text;
}

/** Reads what the blyg says about itself. Each source is optional: a failure leaves its
 *  fields out rather than failing the job, and the prompt says what is unknown. */
export async function gatherFacts(client: BlygClient): Promise<BlygFacts> {
  const facts: BlygFacts = { name: client.blyg.name, origin: client.blyg.origin, title: client.blyg.name, scopes: [], operations: [], recent: [], fetchedAt: Date.now() };
  const [manifest, caps, recent] = await Promise.allSettled([client.manifest(), client.capabilities(), client.recentItems(12)]);
  if (manifest.status === 'fulfilled') {
    const m: Manifest = manifest.value;
    if (m.title) facts.title = m.title;
    if (m.description) facts.description = m.description;
    if (m.author?.name) facts.author = m.author.name;
    const g = /^blygger-studio\/(.+)$/.exec(m.generator ?? '');
    if (g) facts.studio = g[1];
  }
  if (caps.status === 'fulfilled') {
    facts.contractVersion = caps.value.contractVersion;
    facts.scopes = caps.value.scopes ?? [];
    const ops = caps.value.operations;
    facts.operations = Array.isArray(ops) ? ops.map(String) : Object.keys(ops ?? {});
  }
  if (recent.status === 'fulfilled') {
    facts.recent = recent.value.map((i: Item) => ({ id: i.id, kind: i.kind, title: itemTitle(i.contentMd) }));
  }
  return facts;
}

/** A per-blyg cache of facts, refreshed after `ttlMs`. */
export class FactsCache {
  private cache = new Map<string, Promise<BlygFacts>>();
  private ttlMs: number;
  constructor(ttlMs = 10 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }
  get(client: BlygClient, refresh = false): Promise<BlygFacts> {
    const hit = this.cache.get(client.blyg.name);
    if (hit && !refresh) {
      return hit.then(f => (Date.now() - f.fetchedAt > this.ttlMs ? this.get(client, true) : f), () => this.get(client, true));
    }
    const p = gatherFacts(client);
    this.cache.set(client.blyg.name, p);
    return p;
  }
}

const WRITE_OPS = ['createItem', 'updateItem'];

function blygSection(f: BlygFacts): string {
  const lines = [
    `Title: ${f.title}`,
    `Address: ${f.origin}`,
    f.description ? `Description: ${f.description}` : '',
    f.author ? `Author (the byline on drafts you write): ${f.author}` : '',
    f.studio ? `Studio: blygger-studio ${f.studio}${f.contractVersion ? `, API contract ${f.contractVersion}` : ''}` : 'Studio version: unknown',
    f.scopes.length ? `Your grant: ${f.scopes.join(' ')}` : '',
  ].filter(Boolean);
  const canWrite = WRITE_OPS.filter(op => f.operations.includes(op));
  if (f.operations.length) {
    lines.push(`API operations this grant can call (${f.operations.length}): ${f.operations.join(', ')}.`);
    if (canWrite.length < WRITE_OPS.length) lines.push(`Missing: ${WRITE_OPS.filter(o => !canWrite.includes(o)).join(', ')}. Say so if asked to write.`);
  }
  lines.push('You cannot publish, pin, withdraw, delete, change settings or read private items on this grant.');
  return lines.join('\n');
}

function recentSection(f: BlygFacts): string {
  if (!f.recent.length) return 'No recent published items were available.';
  return f.recent.map(r => `- ${r.id} (${r.kind}): ${r.title || '(untitled)'}`).join('\n');
}

export function voiceSection(voice: VoiceSource[]): string {
  if (!voice.length) return "No voice file is written yet. Use your own default voice: clear, plain and direct. Do not imitate or guess at the author's style.";
  return voice.map(v => `<voice_file path="${v.path}">\n${v.text}\n</voice_file>`).join('\n');
}

/** The system prompt for one call. `job` names prompts/jobs/<job>.md, or 'chat'. */
export function systemPrompt(opts: { facts: BlygFacts; voice: VoiceSource[]; house: string; job: 'copyedit' | 'write' | 'inbox' | 'digest' | 'chat' }): string {
  const { facts, voice, house, job } = opts;
  const jobText = job === 'chat' ? readPrompt('chat.md') : readPrompt(`jobs/${job}.md`);
  return [
    readPrompt('rules.md'),
    readPrompt('syntax.md'),
    `# The blyg\n\n${blygSection(facts)}`,
    `# Voice\n\n${voiceSection(voice)}`,
    `# House style\n\n${house || 'None written for this blyg.'}`,
    `# Recent published items (ids you may link with [[id]])\n\n${recentSection(facts)}`,
    jobText,
  ].join('\n\n---\n\n');
}
