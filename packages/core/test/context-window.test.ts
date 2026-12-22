import { expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, createSystemMessage } from '@deepseek-ai/dsh-llm';
import {
  compactUnknownContext,
  contextCapacity,
  fallbackCompactionRange,
  readContextUsage,
} from '../src/runtime/context-window.js';
import { compactionThresholdTokens } from '../src/runtime/idle-compaction.js';

it('uses model capacity and labels a 200K fallback honestly', () => {
  expect(contextCapacity(1_000_000)).toEqual({ contextWindow: 1_000_000, capacitySource: 'model' });
  for (const missing of [undefined, 0, -1, NaN, Infinity])
    expect(contextCapacity(missing)).toEqual({
      contextWindow: 200_000,
      capacitySource: 'estimate',
    });
  expect(
    compactionThresholdTokens({}, { provider: 'custom', model: 'unknown' }, 200_000, 32_000),
  ).toBe(102_464);
  const unknown = { provider: 'custom', model: 'unknown' };
  expect(compactionThresholdTokens({ headroomTokens: 262_144 }, unknown, 200_000, 32_000)).toBe(
    102_464,
  );
  expect(compactionThresholdTokens({ headroomTokens: 8_192 }, unknown, 200_000, 32_000)).toBe(
    159_808,
  );
});

it('shows projected prompt occupancy separately from retained content and skips its scan on switch', () => {
  const snapshot = {
    values: {
      contextPressure: { pressureTokens: 350_000, projectedTokens: 351_000 },
      contextBreakdown: { systemTokens: 30, toolsTokens: 20, messageTokens: 300_000 },
    },
  };
  const projections = { cachedSnapshot: vi.fn(() => snapshot), snapshot: vi.fn(() => snapshot) };
  const meter = {
    measure: vi.fn(() => ({ totalTokens: 4_330_386, surfaceTokens: 30, nodes: [] })),
  };
  const agent = {
    session: {},
    ctx: { get: (key: string) => (key === 'sessionProjections' ? projections : meter) },
  } as unknown as Agent;
  expect(readContextUsage(agent, true)).toEqual({
    usedTokens: 351_000,
    usedTokensSource: 'projected',
  });
  expect(meter.measure).not.toHaveBeenCalled();
  expect(projections.snapshot).not.toHaveBeenCalled();
  expect(readContextUsage(agent)).toMatchObject({
    usedTokens: 351_000,
    usedTokensSource: 'projected',
  });
  expect(meter.measure).toHaveBeenCalledTimes(1);
  expect(readContextUsage(undefined, true)).toEqual({ usedTokens: null });
});

it('reads the summary from the live projection on Hosts without a cached snapshot', () => {
  const measure = vi.fn();
  const projections = {
    snapshot: vi.fn(() => ({ values: { contextPressure: { projectedTokens: 12 } } })),
  };
  const agent = {
    session: {},
    ctx: { get: (key: string) => (key === 'sessionProjections' ? projections : { measure }) },
  } as unknown as Agent;
  expect(readContextUsage(agent, true)).toEqual({ usedTokens: 12, usedTokensSource: 'projected' });
  expect(measure).not.toHaveBeenCalled();
});

it('keeps a cold chip unknown and labels the cached estimate before the first provider sample', () => {
  const cachedSnapshot = vi
    .fn()
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce({
      values: { contextBreakdown: { systemTokens: 20, toolsTokens: 4, messageTokens: 30 } },
    });
  const agent = { session: {}, ctx: { get: () => ({ cachedSnapshot }) } } as unknown as Agent;
  expect(readContextUsage(agent, true)).toEqual({ usedTokens: null });
  expect(readContextUsage(agent, true)).toEqual({ usedTokens: 54, usedTokensSource: 'estimated' });
});

it('retains the latest message and never selects the system prompt', () => {
  const session = Session.create(SessionId('context-window-test'));
  session.append(
    'system/message',
    { turn: 0, step: 0, message: createSystemMessage('System') },
    { surfaceOp: 'append' },
  );
  expect(fallbackCompactionRange(session)).toBeUndefined();
  const first = session.append(
    'user/message',
    createUserMessage({
      content: [{ type: 'text', text: 'Old request' }],
      source: { kind: 'user' },
    }),
    { surfaceOp: 'append' },
  );
  expect(fallbackCompactionRange(session)).toBeUndefined();
  session.append(
    'user/message',
    createUserMessage({
      content: [{ type: 'text', text: 'New request' }],
      source: { kind: 'user' },
    }),
    { surfaceOp: 'append' },
  );
  expect(fallbackCompactionRange(session)).toEqual({ start: first.seq, end: first.seq });
});

function removedModelAgent() {
  const removed = { provider: 'deepseek', model: 'removed-model' };
  const resolveModelInfo = vi.fn(async (provider: string, model: string) => {
    if (provider === removed.provider && model === removed.model)
      throw Object.assign(new Error(`No adapter for ${provider}/${model}`), { code: 'NO_ADAPTER' });
    return { context: { contextWindow: 1_000_000 }, defaultMaxTokens: 32_000 };
  });
  const measure = vi.fn(() => ({ totalTokens: 900_000 }));
  const compactRegion = vi.fn(async () => undefined);
  const agent = {
    session: {
      id: 'orchestrator-ada',
      requestHeader: () => ({ config: { ...removed, maxTokens: 32_000 } }),
    },
    ctx: {
      llm: { resolveModelInfo },
      logger: { info: vi.fn() },
      get: (name: string) =>
        name === 'tokenMeter' ? { measure } : name === 'compaction' ? { compactRegion } : undefined,
    },
  } as unknown as Agent;
  return { agent, resolveModelInfo, compactRegion };
}

it('protects context with the current model selection, not a removed previous model', async () => {
  const { agent, resolveModelInfo, compactRegion } = removedModelAgent();
  const selected = { provider: 'deepseek', model: 'deepseek-v4-pro' };
  await expect(
    compactUnknownContext(agent, new AbortController().signal, {}, selected),
  ).resolves.toBeUndefined();
  expect(resolveModelInfo).toHaveBeenCalledWith('deepseek', 'deepseek-v4-pro', expect.anything());
  expect(resolveModelInfo).not.toHaveBeenCalledWith('deepseek', 'removed-model', expect.anything());
  expect(compactRegion).not.toHaveBeenCalled();
});

it('skips context protection instead of failing the Turn when no route resolves', async () => {
  const { agent, compactRegion } = removedModelAgent();
  await expect(compactUnknownContext(agent, new AbortController().signal)).resolves.toBeUndefined();
  expect(compactRegion).not.toHaveBeenCalled();
  const aborted = new AbortController();
  aborted.abort();
  await expect(compactUnknownContext(agent, aborted.signal)).rejects.toThrow('No adapter');
});
