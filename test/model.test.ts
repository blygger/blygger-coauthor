import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnthropicProvider, CostBreaker, EXE_GATEWAY_URL, ModelError, costOf, makeProvider, metered, type Provider } from '../src/model.ts';
import { JsonStore } from '../src/store.ts';

test('exe-gateway: no key needed, the gateway URL, its own name', () => {
  const p = makeProvider({ provider: 'exe-gateway', model: 'claude-sonnet-5-5' }, 'host', {}) as AnthropicProvider;
  assert.equal(p.name, 'exe-gateway');
  assert.equal(p.baseURL, EXE_GATEWAY_URL);
  const q = makeProvider({ provider: 'exe-gateway', model: 'claude-sonnet-5-5', baseUrl: 'https://other.int.exe.xyz' }, 'host', {}) as AnthropicProvider;
  assert.equal(q.baseURL, 'https://other.int.exe.xyz');
  // The anthropic provider still needs its key; claude-code is still local-only.
  assert.throws(() => makeProvider({ provider: 'anthropic', model: 'claude-sonnet-5-5', key: 'NOPE' }, 'host', {}), ModelError);
  assert.throws(() => makeProvider({ provider: 'claude-code', model: 'sonnet' }, 'host', {}), /only in local mode/);
});

test('the breaker charges a provider\'s cost factor on top of list price', async () => {
  const breaker = new CostBreaker(new JsonStore(mkdtempSync(join(tmpdir(), 'coauthor-cost-')), 'costs.json'), 5);
  const usage = { input: 3145, output: 300 };
  const fake = (costFactor?: number): Provider => ({ name: 'x', model: 'claude-sonnet-5-5', complete: async () => ({ text: '', model: 'claude-sonnet-5-5', usage, costFactor }) });
  await metered(fake(), breaker).complete({ system: '', prompt: '' });
  const list = costOf('claude-sonnet-5-5', usage);
  assert.ok(Math.abs(breaker.spentToday() - list) < 1e-12);
  await metered(fake(1.1), breaker).complete({ system: '', prompt: '' });
  // Measured on the gateway for this call: $0.010219 against $0.00929 at list.
  assert.ok(Math.abs(breaker.spentToday() - list * 2.1) < 1e-12);
  assert.ok(Math.abs(list * 1.1 - 0.010219) < 1e-6);
});
