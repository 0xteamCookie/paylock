import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chosenModel, effectiveModel, ensureAgentForModel } from '../src/setup.js';
import type { TrueForgeClient } from '../src/trueforgeClient.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The default comes from the manifest, so the tests read it instead of assuming one.
const MANIFEST_MODEL: string = JSON.parse(readFileSync(path.resolve(__dirname, '../../../agent/paylock-agent.json'), 'utf8')).manifest.model.name;
const DEFAULT_ALIAS = MANIFEST_MODEL.replace(/^tfgateway\//, '');
const OTHER = DEFAULT_ALIAS === 'haiku' ? 'sonnet' : 'haiku';

const saved = { ...process.env };
beforeEach(() => {
  process.env.TF_HOST = 'http://127.0.0.1:1'; // unreachable on purpose: the model list falls back to the aliases
  process.env.TF_API_KEY = 'x';
  delete process.env.PAYLOCK_MODEL;
});
afterEach(() => {
  process.env = { ...saved };
});

function fakeTf() {
  const agents: { name: string; manifest: Record<string, any> }[] = [];
  const tf = {
    upsertSetting: async () => {},
    upsertAgent: async (name: string, _d: string, manifest: Record<string, any>) => void agents.push({ name, manifest }),
  } as unknown as TrueForgeClient;
  return { tf, agents };
}

describe('model precedence', () => {
  it('uses the manifest default when nothing is set', () => {
    expect(chosenModel()).toBeUndefined();
    expect(effectiveModel()).toBe(MANIFEST_MODEL);
  });

  it('PAYLOCK_MODEL beats the manifest, and accepts aliases or gateway ids', () => {
    process.env.PAYLOCK_MODEL = 'haiku';
    expect(effectiveModel()).toBe('tfgateway/haiku');
    process.env.PAYLOCK_MODEL = 'tfy-managed/claude-haiku-5-5';
    expect(effectiveModel()).toBe('tfgateway/haiku');
  });

  it('a per-run choice beats PAYLOCK_MODEL', () => {
    process.env.PAYLOCK_MODEL = 'haiku';
    expect(effectiveModel('gpt')).toBe('tfgateway/gpt');
    expect(chosenModel('  ')).toBe('haiku');
  });
});

describe('ensureAgentForModel', () => {
  it('returns the normal agent, with no copy, for no model or the manifest model', async () => {
    const { tf, agents } = fakeTf();
    expect(await ensureAgentForModel(undefined, tf)).toBe('paylock-agent');
    expect(await ensureAgentForModel(DEFAULT_ALIAS, tf)).toBe('paylock-agent');
    // The normal agent is re-registered with the manifest's own model each time, never as a copy.
    expect(agents.map((a) => a.name)).toEqual(['paylock-agent', 'paylock-agent']);
    expect(agents.every((a) => a.manifest.model.name === MANIFEST_MODEL)).toBe(true);
  });

  it('registers a copy with the resolved model for any other model', async () => {
    const { tf, agents } = fakeTf();
    const name = await ensureAgentForModel(OTHER, tf);
    expect(name).toBe(`paylock-agent-${OTHER}`);
    expect(agents[0]?.manifest.model.name).toBe(`tfgateway/${OTHER}`);
    expect(agents[0]?.manifest.instructions).toBeTruthy();
  });
});
