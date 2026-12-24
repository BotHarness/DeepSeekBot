import { Context } from '@deepseek-ai/cordis';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createBridgeMethods } from '../src/bridge/methods.js';
import type { TobCliWriteProposal } from '../src/features/tob/cli-broker.js';
import { captureManagementCli, type TobShellDependencies } from '../src/features/tob/plugin.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { event, fixture, sharedTarget } from './messaging-inbound-fixtures.js';

vi.mock('../src/workspaces/grant-execution.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/workspaces/grant-execution.js')>()),
  grantExecutionDenial: () => undefined,
}));

async function setup() {
  const covered: boolean[] = [];
  const argv = ['schedule-delete', 'daily', '--expected-revision', '3'];
  const proposal: TobCliWriteProposal = {
    command: 'schedule-delete',
    target: 'schedule-delete',
    via: 'cli',
    previousValue: null,
    patch: { argv },
  };
  const fx = await fixture({
    onRun: async (run) => {
      const captured = captureManagementCli(
        new Context(),
        { core: fx.core, tobOperations: {} } as unknown as TobShellDependencies,
        {
          agent: { session: { id: run.sessionId } },
          callId: 'routine-source',
          signal: new AbortController().signal,
        } as never,
        false,
      )!;
      const scope = captured.beginWrite!(proposal, { command: 'cli', args: { argv, cwd: '/' } });
      expect(scope.authorize).not.toThrow();
      covered.push(scope.routineManagementCovered!());
    },
  });
  const channelId = await sharedTarget(fx);
  fx.core.tob.setManagementGrant(OWNER_HUMAN_CONTEXT, 'ada', 'manage-app', true);
  fx.core.tob.setRoutineManagementApproval(OWNER_HUMAN_CONTEXT, 'ada', true);
  return { fx, covered, channelId };
}

it('covers a routine management write that the Owner asks for in the Bot DM', async () => {
  const { fx, covered } = await setup();
  const dm = fx.core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, 'ada', 'Ada')!;
  const sent = await createBridgeMethods(OWNER_HUMAN_CONTEXT, { ...fx.core }).channelSend({
    channelId: dm.id,
    messageId: 'human-' + randomUUID(),
    body: 'Delete the daily schedule',
  });
  expect(sent.ok).toBe(true);
  await fx.idle();
  expect(covered).toEqual([true]);
});

it('leaves a write started from external IM to the Bot approval selection', async () => {
  const { fx, covered } = await setup();
  await fx.enable();
  const message = event({ actor: { kind: 'user', id: 'ou-outside', name: 'Outside sender' } });
  await fx.receive({ ...message, reply: { ...message.reply, actorId: 'ou-outside' } });
  await fx.idle();
  expect(covered).toEqual([false]);
});

it('leaves a write started from a Group to the Bot approval selection', async () => {
  const { fx, covered, channelId } = await setup();
  const messageId = 'human-' + randomUUID();
  await fx.core.channels.appendMessage(OWNER_HUMAN_CONTEXT, channelId, {
    id: messageId,
    at: new Date().toISOString(),
    author: { kind: 'human' },
    body: '@Ada delete the daily schedule',
    mentions: [{ botSlug: 'ada', label: 'Ada', start: 0, end: 4 }],
  });
  fx.core.runtime.admitGroupMessage(channelId, messageId);
  await fx.idle();
  expect(covered).toEqual([false]);
});
