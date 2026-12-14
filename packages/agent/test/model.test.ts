import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chosenModel, effectiveModel, ensureAgentForModel } from '../src/setup.js';
import type { TrueForgeClient } from '../src/trueforgeClient.js';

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
    expect(effectiveModel()).toBe('tfgateway/sonnet');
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
    expect(await ensureAgentForModel('sonnet', tf)).toBe('paylock-agent');
    expect(agents).toHaveLength(0);
  });

  it('registers a copy with the resolved model for any other model', async () => {
    const { tf, agents } = fakeTf();
    const name = await ensureAgentForModel('haiku', tf);
    expect(name).toBe('paylock-agent-haiku');
    expect(agents[0]?.manifest.model.name).toBe('tfgateway/haiku');
    expect(agents[0]?.manifest.instructions).toBeTruthy();
  });
});
