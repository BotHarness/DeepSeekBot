import { Context } from '@deepseek-ai/cordis';
import { expect, it, onTestFinished, vi } from 'vitest';

import { onRequestFailure, type FailedRequest } from '../src/runtime/request-failure.js';

type Dispatch = (
  name: string,
  payload: unknown,
  next: () => Promise<unknown>,
) => Promise<{ kind: 'retry' } | 'delegated' | undefined>;

const failure = { code: 'RATE_LIMIT', message: 'Rate limited', status: 429 };
const shared = {
  agent: { id: 'a' },
  turn: 2,
  step: 3,
  signal: new AbortController().signal,
};
const delegate = async () => 'delegated' as const;

function fixture() {
  const ctx = new Context();
  onTestFinished(() => ctx.fiber.dispose());
  const listener = vi.fn(async (_request: FailedRequest) => ({
    kind: 'retry' as const,
  }));
  onRequestFailure(ctx, listener);
  return {
    ctx,
    listener,
    dispatch: ctx.waterfall.bind(ctx) as unknown as Dispatch,
  };
}

it('receives a failed request from agent/request-error on DSH 0.2 and 0.3', async () => {
  const { dispatch, listener } = fixture();
  const payload = {
    ...shared,
    provider: 'local',
    failure,
    retryPolicy: undefined,
  };

  await expect(dispatch('agent/request-error', payload, delegate)).resolves.toEqual({
    kind: 'retry',
  });
  expect(listener.mock.calls[0]?.[0]).toEqual(payload);
});

it.each(['error', 'aborted'])(
  'receives an attempt that finished with %s from agent/request-finish on DSH 0.4',
  async (kind) => {
    const { dispatch, listener } = fixture();
    const payload = {
      ...shared,
      config: { provider: 'local', model: 'flash' },
      reason: { kind, failure },
      retryPolicy: { mode: 'normal' },
    };

    await expect(dispatch('agent/request-finish', payload, delegate)).resolves.toEqual({
      kind: 'retry',
    });
    expect(listener.mock.calls[0]?.[0]).toMatchObject({
      ...shared,
      provider: 'local',
      failure,
      retryPolicy: { mode: 'normal' },
    });
  },
);

it.each(['stop', 'tool-calls', 'length'])(
  'leaves an attempt that finished with %s to the next listener',
  async (kind) => {
    const { dispatch, listener } = fixture();
    const payload = {
      ...shared,
      config: { provider: 'local' },
      reason: { kind },
    };

    await expect(dispatch('agent/request-finish', payload, delegate)).resolves.toBe('delegated');
    expect(listener).not.toHaveBeenCalled();
  },
);

it.each(['agent/request-error', 'agent/request-finish'])(
  'runs a prepended listener before earlier ones on %s',
  async (name) => {
    const { ctx, dispatch } = fixture();
    const order: string[] = [];
    onRequestFailure(ctx, async (_request, next) => {
      order.push('appended');
      return next();
    });
    onRequestFailure(
      ctx,
      async (_request, next) => {
        order.push('prepended');
        return next();
      },
      { prepend: true },
    );
    const payload = {
      ...shared,
      provider: 'local',
      failure,
      config: { provider: 'local' },
      reason: { kind: 'error', failure },
    };

    await dispatch(name, payload, delegate);
    expect(order).toEqual(['prepended']);
  },
);
