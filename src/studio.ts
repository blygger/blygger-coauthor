// Studio compatibility (docs/design.md §3.2). The manifest's `generator` names the
// studio release publicly, so the minimum-version check needs no credential.
import { readFileSync } from 'node:fs';

export function minStudio(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { blygger: { minStudio: string } };
  return pkg.blygger.minStudio;
}

/** -1, 0 or 1. Plain x.y.z only; anything else is not comparable. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
    if (!m) throw new Error(`not a version: ${v}`);
    return m.slice(1).map(Number);
  };
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export type StudioCheck = { ok: true; version: string; title?: string } | { ok: false; version?: string; title?: string; reason: string };

export async function checkStudio(origin: string, fetchFn: typeof fetch = fetch, required = minStudio()): Promise<StudioCheck> {
  const res = await fetchFn(new URL('blyg.json', origin), { headers: { accept: 'application/json' } });
  if (!res.ok) return { ok: false, reason: `manifest answered ${res.status}` };
  const manifest = (await res.json()) as { generator?: unknown; title?: unknown };
  const generator = String(manifest.generator ?? '');
  const title = typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title.trim() : undefined;
  const m = /^blygger-studio\/(\d+\.\d+\.\d+)$/.exec(generator);
  if (!m) return { ok: false, title, reason: `not a blygger-studio node (generator "${generator}")` };
  const version = m[1];
  if (compareVersions(version, required) < 0) {
    return { ok: false, version, title, reason: `studio ${version} is older than this coauthor release supports (minStudio ${required})` };
  }
  return { ok: true, version, title };
}
