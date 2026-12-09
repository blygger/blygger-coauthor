// The blyg folder's coauthor.json (docs/design.md §3.1). The agent reads it and never
// writes it. Key values are not here: `key` fields name environment variables on the host.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type BlygConfig = { name: string; origin: string; api: string };
export type ModelConfig = { provider: string; model: string; key: string };
export type Config = {
  agent: { host: string; reference?: string };
  blygs: BlygConfig[];
  models: Record<string, ModelConfig>;
  copyedit?: { defaultMode?: 'suggest' | 'auto' };
  notify?: { channel?: string };
};

export function loadConfig(folder = process.env.BLYG_FOLDER ?? ''): Config {
  if (!folder) throw new Error('BLYG_FOLDER is not set');
  const config = JSON.parse(readFileSync(join(folder, 'coauthor.json'), 'utf8')) as Config;
  if (!config.agent?.host || !Array.isArray(config.blygs) || config.blygs.length === 0) {
    throw new Error('coauthor.json needs agent.host and at least one blyg');
  }
  for (const blyg of config.blygs) {
    if (!/^https:\/\/.+\/$/.test(blyg.origin)) throw new Error(`blyg ${blyg.name}: origin must be an https URL ending in /`);
  }
  return config;
}

export function findBlyg(config: Config, name: string): BlygConfig {
  const blyg = config.blygs.find(b => b.name === name);
  if (!blyg) throw new Error(`no blyg named ${name} in coauthor.json`);
  return blyg;
}
