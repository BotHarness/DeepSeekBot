import { describe, expect, it, vi } from 'vitest';

import { mountPermissionTracking } from '../src/features/workspaces/plugin.js';

const NOTICE = /权限模式被单独改动过/u;

function setup(append = vi.fn(async (..._args: unknown[]) => undefined)) {
  const warn = vi.fn();
  const ctx = { effect: vi.fn(), get: () => undefined, logger: { warn } };
  const core = {
    ownership: {
      resolve: (sessionId: string) => ({
        sessionId,
        botSlug: 'ada',
        rootRole: 'orchestrator',
        provenance: 'direct',
      }),
    },
    registry: { get: () => ({ slug: 'ada' }) },
    assignmentAccess: { get: () => undefined },
    channels: {
      getOrCreateDm: () => ({ id: 'dm-ada' }),
      appendMessage: append,
    },
  };
  const { recordOrchestratorPermission } = mountPermissionTracking(ctx as never, core as never);
  return {
    append,
    warn,
    step: (id: string, changed: boolean) => recordOrchestratorPermission({ id } as never, changed),
  };
}

describe('Orchestrator permission notice', () => {
  it('tells the owner once per Session and logs every restore', () => {
    const { append, warn, step } = setup();
    step('chat-1', false);
    for (let index = 0; index < 4; index++) step('chat-1', true);
    expect(append).toHaveBeenCalledOnce();
    expect(append.mock.calls[0]?.[2]).toMatchObject({
      body: expect.stringMatching(NOTICE),
    });
    expect(warn).toHaveBeenCalledTimes(4);
    step('chat-2', false);
    step('chat-2', true);
    expect(append).toHaveBeenCalledTimes(2);
  });

  it('tries again after the notice could not be saved', async () => {
    const append = vi.fn(async (..._args: unknown[]) => undefined);
    append.mockRejectedValueOnce(new Error('disk full'));
    const { step } = setup(append);
    step('chat-1', false);
    step('chat-1', true);
    await vi.waitFor(async () => {
      step('chat-1', true);
      expect(append).toHaveBeenCalledTimes(2);
    });
    await Promise.resolve();
    step('chat-1', true);
    expect(append).toHaveBeenCalledTimes(2);
  });
});
