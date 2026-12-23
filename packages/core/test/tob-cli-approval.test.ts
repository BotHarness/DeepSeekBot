import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval';
import type { ChannelMessage, ChannelRecord } from '../src/channels/channel.js';
import type { ChannelStore } from '../src/channels/store.js';
import type { SessionOwnership } from '../src/sessions/ownership.js';
import {
  ALWAYS_ASK_CLI_COMMANDS,
  approveTobCliOperation,
} from '../src/features/tob/cli-approval.js';
import {
  ROUTINE_MANAGEMENT_APPROVAL,
  routineManagementCovers,
} from '../src/bots/routine-management-approval.js';
import { startTobCliBroker, type TobCliWriteProposal } from '../src/features/tob/cli-broker.js';
import {
  classifyTobHostCli,
  createTobHostCliOperations,
} from '../src/features/tob/cli-host-commands.js';
import { cliEffects, hasCliDeclaration } from '../src/kernel/cli-effects.js';
import { CLI_FAMILIES, resolvedCliCommand } from '../src/kernel/cli-invocation.js';
import { TobError } from '../src/tob/service.js';
import { ChannelToolApproval, type ToolAutoApproval } from '../src/workspaces/tool-approval.js';
import type { ToolApprovalRuleStore } from '../src/workspaces/tool-approval-rules.js';
import { recordAppend } from './helpers.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((close) => close());
});

function fixture(policy?: { rules?: ToolApprovalRuleStore; autoApproval?: ToolAutoApproval }) {
  const messages: ChannelMessage[] = [];
  const channel = { id: 'dm-tob', type: 'dm', botSlug: 'tob' } as ChannelRecord;
  const channels = {
    get: (id: string) => (id === channel.id ? channel : undefined),
    message: (_id: string, messageId: string) =>
      messages.find((message) => message.id === messageId),
    appendMessage: recordAppend(messages),
  } as unknown as ChannelStore;
  const owner = { sessionId: 'tob-root', botSlug: 'tob', rootRole: 'orchestrator' as const };
  const ownership = { resolve: () => owner } as unknown as SessionOwnership;
  const actor = {
    session: { id: owner.sessionId, header: { cwd: '/test/tob' }, snapshotEvents: () => [] },
  } as unknown as Agent;
  let scope = 'initial';
  let authorized = true;
  let fullAccess = false;
  const channelApproval = new ChannelToolApproval(
    channels,
    ownership,
    policy?.rules,
    () => scope,
    undefined,
    undefined,
    undefined,
    policy?.autoApproval,
    () => fullAccess,
  );
  cleanups.push(() => channelApproval.close());
  const controller = new AbortController();
  const execution = {
    agent: actor,
    name: 'shell',
    callId: ToolCallId('original-shell'),
    arguments: { command: 'deepseekbot settings-set botharness-client --patch-stdin' },
    token: Symbol('shell'),
    signal: controller.signal,
  } as ToolExecution;
  const operation: TobCliWriteProposal = {
    ns: 'botharness-client',
    patch: { assignmentConcurrencyLimit: 3 },
    previousValue: { assignmentConcurrencyLimit: 8 },
    expectedRevision: 4,
  };
  const authorize = vi.fn(() => {
    if (!authorized) throw new TobError('agent-context-expired');
  });
  const request = vi.fn(
    async (input: Parameters<ApprovalService['request']>[0]) =>
      (await channelApproval.ask(input)) ?? 'unavailable',
  );
  const approval = { request } as unknown as ApprovalService;
  const options = {
    execution,
    operation,
    signal: controller.signal,
    authorize,
    approval,
    channelApproval,
    fullAccess: () => fullAccess,
  };
  const track = vi.spyOn(channelApproval, 'track');
  async function card(index = 0) {
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.toolApprovalRequest).length).toBeGreaterThan(index),
    );
    return messages.filter((m) => m.toolApprovalRequest)[index]!;
  }
  return {
    options,
    channelApproval,
    execution,
    operation,
    messages,
    card,
    controller,
    request,
    track,
    authorize,
    setScope: (value: string) => {
      scope = value;
    },
    revoke: () => {
      authorized = false;
    },
    setFullAccess: (value: boolean) => {
      fullAccess = value;
    },
  };
}

function writeAfterApproval(options: Parameters<typeof approveTobCliOperation>[0]) {
  const write = vi.fn();
  const result = approveTobCliOperation(options).then(
    (guard) => {
      guard();
      write();
      return { ok: true as const, guard };
    },
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { result, write };
}

describe('Tob CLI operations use existing Channel approval', () => {
  describe('Routine management commands', () => {
    const askHuman = () => vi.fn(async () => ({ outcome: 'ask-human' as const, reason: 'Ask' }));
    const botTemplate = (review: ToolAutoApproval['review']) => ({
      template: () => ({ name: 'cautious', text: 'Cautious' }),
      review,
      log: vi.fn(),
    });
    const genericWrite = (argv: string[]): TobCliWriteProposal => ({
      command: argv[0]!,
      target: argv[0]!,
      via: 'cli',
      previousValue: null,
      patch: { argv },
    });

    it('runs a covered write without a card, audits it and never asks the Bot’s template', async () => {
      const review = vi.fn(async () => ({ outcome: 'ask-human' as const, reason: 'Ask' }));
      const f = fixture({ autoApproval: botTemplate(review) });
      const pending = writeAfterApproval({ ...f.options, routineManagementCovered: () => true });
      expect(await pending.result).toMatchObject({ ok: true });
      expect(pending.write).toHaveBeenCalledTimes(1);
      expect(f.messages.filter((m) => m.toolApprovalRequest)).toEqual([]);
      expect(f.messages).toHaveLength(1);
      expect(f.messages[0]?.toolAutoApproval).toMatchObject({
        botSlug: 'tob',
        template: ROUTINE_MANAGEMENT_APPROVAL,
        outcome: 'allowed',
        reason: 'Covered by Routine management commands.',
      });
      expect(review).not.toHaveBeenCalled();
    });

    it('leaves a call that is not a management write on the Bot’s own template', async () => {
      const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Fine' }));
      const f = fixture({ autoApproval: botTemplate(review) });
      const call = {
        ...f.execution,
        callId: ToolCallId('plain-shell'),
        arguments: { command: 'git push origin main' },
      };
      const untrack = f.channelApproval.track(call, 'operation', false);
      const outcome = await f.channelApproval.ask({
        agent: f.execution.agent!,
        toolName: call.name,
        callId: call.callId,
      });
      untrack?.();
      expect(outcome).toBe('allowed-once');
      expect(review).toHaveBeenCalledTimes(1);
      expect(f.messages.map((m) => m.toolAutoApproval?.template)).toEqual(['cautious']);
    });

    it.each([
      ['schedule-delete', ['schedule-delete', 'daily', '--expected-revision', '3']],
      ['an edit of another Bot', ['update', 'ada', '--name', 'Ada']],
    ])('covers %s without a category allow-list', async (_label, argv) => {
      const f = fixture({ autoApproval: botTemplate(askHuman()) });
      const pending = writeAfterApproval({
        ...f.options,
        operation: genericWrite(argv),
        routineManagementCovered: () => true,
      });
      expect(await pending.result).toMatchObject({ ok: true });
      expect(f.messages.filter((m) => m.toolApprovalRequest)).toEqual([]);
      expect(f.messages[0]?.toolAutoApproval?.outcome).toBe('allowed');
    });

    it.each([...ALWAYS_ASK_CLI_COMMANDS].filter((command) => command !== 'skills-add'))(
      'still shows a card for always-ask %s while the entry covers it',
      async (command) => {
        const covered = vi.fn(() => true);
        const f = fixture({ autoApproval: botTemplate(askHuman()) });
        const pending = writeAfterApproval({
          ...f.options,
          operation: genericWrite([command, 'ada']),
          routineManagementCovered: covered,
        });
        const card = await f.card();
        expect(pending.write).not.toHaveBeenCalled();
        expect(f.messages.some((m) => m.toolAutoApproval)).toBe(false);
        await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
        expect(await pending.result).toMatchObject({
          ok: false,
          error: { code: 'approval-denied' },
        });
      },
    );

    it('falls back to the Bot’s own selection for a write outside the grant or pre-upgrade scope', async () => {
      const review = vi.fn(async () => ({ outcome: 'ask-human' as const, reason: 'Ask' }));
      const f = fixture({ autoApproval: botTemplate(review) });
      const outside = () =>
        routineManagementCovers(['manage-app', 'manage-bots'], ['manage-app', 'manage-bots'], {
          capabilities: ['manage-app'],
        });
      const pending = writeAfterApproval({ ...f.options, routineManagementCovered: outside });
      const card = await f.card();
      expect(review).toHaveBeenCalledTimes(1);
      expect(pending.write).not.toHaveBeenCalled();
      expect(
        f.messages.filter((m) => m.toolAutoApproval?.template === ROUTINE_MANAGEMENT_APPROVAL),
      ).toEqual([]);
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('asks with a card for an uncovered write when the Bot’s Auto approval is Off', async () => {
      const f = fixture({
        autoApproval: { template: () => undefined, review: vi.fn(), log: vi.fn() },
      });
      const pending = writeAfterApproval({ ...f.options, routineManagementCovered: () => false });
      const card = await f.card();
      expect(pending.write).not.toHaveBeenCalled();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('stops an in-flight decision when the entry is turned off and asks for the next write', async () => {
      let on = true;
      const f = fixture({ autoApproval: botTemplate(askHuman()) });
      const options = { ...f.options, routineManagementCovered: () => on };
      const guard = await approveTobCliOperation(options);
      on = false;
      expect(() => guard()).toThrow('approval-authority-changed');
      const next = writeAfterApproval(options);
      const card = await f.card();
      expect(next.write).not.toHaveBeenCalled();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await next.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('does not audit or allow when the entry is turned off before the audit commits', async () => {
      let on = true;
      const covered = vi.fn(() => {
        const value = on;
        if (covered.mock.calls.length >= 1) on = false;
        return value;
      });
      const f = fixture({ autoApproval: botTemplate(askHuman()) });
      const pending = writeAfterApproval({ ...f.options, routineManagementCovered: covered });
      const card = await f.card();
      expect(pending.write).not.toHaveBeenCalled();
      expect(f.messages.some((m) => m.toolAutoApproval?.outcome === 'allowed')).toBe(false);
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('keeps the source binding after a routine approval', async () => {
      const f = fixture({ autoApproval: botTemplate(askHuman()) });
      const guard = await approveTobCliOperation({
        ...f.options,
        routineManagementCovered: () => true,
      });
      f.revoke();
      expect(() => guard()).toThrow('agent-context-expired');
    });

    it('gives Full Access no bypass: an uncovered management write still shows a card', async () => {
      const f = fixture({ autoApproval: botTemplate(askHuman()) });
      f.setFullAccess(true);
      const pending = writeAfterApproval({ ...f.options, routineManagementCovered: () => false });
      const card = await f.card();
      expect(pending.write).not.toHaveBeenCalled();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });
  });

  it('requires the live grant and the entry’s scope to cover every required capability', () => {
    const app = { capabilities: ['manage-app'] as const };
    expect(routineManagementCovers(['manage-app'], ['manage-app', 'manage-bots'], app)).toBe(true);
    expect(routineManagementCovers(['manage-bots'], ['manage-app', 'manage-bots'], app)).toBe(
      false,
    );
    expect(routineManagementCovers(['manage-app'], [], app)).toBe(false);
    expect(routineManagementCovers([], ['manage-app'], app)).toBe(false);
    expect(routineManagementCovers(['manage-app'], ['manage-app'], undefined)).toBe(false);
  });

  it('accepts a committed model-review approval for an ordinary settings write', async () => {
    const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
    const f = fixture({
      autoApproval: {
        template: () => ({ name: 'routine', text: 'Allow ordinary settings' }),
        review,
        log: vi.fn(),
      },
    });
    const pending = writeAfterApproval(f.options);
    const result = await pending.result;
    expect(result).toMatchObject({ ok: true });
    expect(pending.write).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledTimes(1);
    expect(f.messages.some((message) => message.toolAutoApproval?.outcome === 'allowed')).toBe(
      true,
    );
    expect(f.channelApproval.requests('tob')).toEqual([]);
    f.setScope('changed');
    if (!result.ok) throw new Error('Expected approved write');
    expect(() => result.guard()).toThrow('approval-authority-changed');
  });

  it.each([
    [{ ns: 'botharness-client', patch: { developerMode: true } }],
    [{ ns: 'botharness-client', patch: { showBotSessions: false } }],
    [
      {
        ns: 'botharness-client',
        patch: { assignmentConcurrencyLimit: 3, showApprovalReviewSessions: true },
      },
    ],
    [{ command: 'developer-mode-set', patch: { argv: ['developer-mode-set', '--enabled'] } }],
    [{ patch: { argv: ['settings-set', 'botharness-client', '--patch-stdin'] } }],
    [{ patch: { argv: ['settings-set', '--patch-stdin', ' botharness-client'] } }],
  ])('asks the Human for %j even with Full Access and a Reviewer', async (change) => {
    const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
    const f = fixture({
      autoApproval: {
        template: () => ({ name: 'routine', text: 'Allow ordinary settings' }),
        review,
        log: vi.fn(),
      },
    });
    f.setFullAccess(true);
    const operation = {
      command: 'settings-set',
      target: 'botharness-client',
      previousValue: null,
      ...change,
    } as unknown as TobCliWriteProposal;
    const pending = writeAfterApproval({ ...f.options, operation });
    const card = await f.card();
    expect(pending.write).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    expect(await pending.result).toMatchObject({ ok: true });
    expect(pending.write).toHaveBeenCalledTimes(1);
  });

  it('denies an unapproved management write even under Full Access', async () => {
    const f = fixture();
    f.setFullAccess(true);
    const pending = writeAfterApproval({ ...f.options, approval: undefined });
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-unavailable' },
    });
    expect(pending.write).not.toHaveBeenCalled();
    expect(f.messages).toEqual([]);
  });

  it('accepts a committed Human override for an ordinary settings write', async () => {
    const f = fixture();
    f.messages.push({
      id: 'ordinary-rejection',
      at: new Date().toISOString(),
      author: { kind: 'system' },
      body: 'Rejected',
      toolAutoApproval: {
        botSlug: 'tob',
        sessionId: 'tob-root',
        callId: 'older-settings-call',
        toolName: 'deepseekbot settings-set',
        input: JSON.stringify({
          parentShellCallId: 'original-shell',
          scope: 'global',
          ...f.operation,
        }),
        template: 'routine',
        outcome: 'rejected',
        reason: 'Needs review',
      },
    });
    expect(
      await f.channelApproval.overrideRejection(
        OWNER_HUMAN_CONTEXT,
        'dm-tob',
        'ordinary-rejection',
      ),
    ).toMatchObject({
      ok: true,
    });
    const pending = writeAfterApproval(f.options);
    expect(await pending.result).toMatchObject({ ok: true });
    expect(pending.write).toHaveBeenCalledTimes(1);
    expect(f.channelApproval.requests('tob')).toEqual([]);
  });

  it('rejects an ordinary native approval outcome without a committed decision or review', async () => {
    const f = fixture();
    f.request.mockResolvedValueOnce('allowed-once');
    const pending = writeAfterApproval(f.options);
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-authority-changed' },
    });
    expect(pending.write).not.toHaveBeenCalled();
  });

  it('reviews parsed global old/new values and revision without replacing the parent Shell call', async () => {
    const f = fixture();
    const untrackShell = f.channelApproval.track(f.execution)!;
    const pending = approveTobCliOperation(f.options);
    const card = await f.card();
    const details = card.toolApprovalRequest!;
    expect(details.toolName).toBe('deepseekbot settings-set');
    expect(details.callId).not.toBe(f.execution.callId);
    expect(JSON.parse(details.input)).toEqual({
      parentShellCallId: 'original-shell',
      scope: 'global',
      ...f.operation,
    });
    expect(f.request).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: f.execution.agent,
        callId: details.callId,
        toolName: details.toolName,
        signal: f.controller.signal,
      }),
    );
    expect(
      f.channelApproval.executionGuard(f.execution.agent!, f.execution.callId)?.(
        f.execution.name,
        f.execution.arguments,
      ),
    ).toBe(true);
    expect(
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once'),
    ).toBe(true);
    const guard = await pending;
    expect(() => guard()).not.toThrow();

    expect(f.channelApproval.executionGuard(f.execution.agent!, details.callId)).toBeUndefined();
    expect(
      f.channelApproval.executionGuard(f.execution.agent!, f.execution.callId)?.(
        f.execution.name,
        f.execution.arguments,
      ),
    ).toBe(true);
    expect(f.execution.name).toBe('shell');
    expect(f.execution.arguments).toEqual({
      command: 'deepseekbot settings-set botharness-client --patch-stdin',
    });
    untrackShell();
  });

  it('gives two CLI operations inside the same Shell distinct approval identities', async () => {
    const f = fixture();
    const first = writeAfterApproval(f.options);
    const second = writeAfterApproval(f.options);
    const one = await f.card(0),
      two = await f.card(1);
    expect(one.toolApprovalRequest!.callId).not.toBe(two.toolApprovalRequest!.callId);
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', one.id, 'rejected');
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', two.id, 'rejected');
    expect(await first.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    expect(await second.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    expect(first.write).not.toHaveBeenCalled();
    expect(second.write).not.toHaveBeenCalled();
    for (const message of [one, two])
      expect(
        f.channelApproval.executionGuard(f.execution.agent!, message.toolApprovalRequest!.callId),
      ).toBeUndefined();
  });

  it('cancelled Human approval cannot reach the write and releases tracking', async () => {
    const f = fixture();
    const pending = writeAfterApproval(f.options);
    const card = await f.card();
    f.controller.abort();
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-cancelled' },
    });
    expect(pending.write).not.toHaveBeenCalled();
    expect(
      f.channelApproval.executionGuard(f.execution.agent!, card.toolApprovalRequest!.callId),
    ).toBeUndefined();
  });

  it('fails closed when native approval is missing, or tracking cannot establish ownership', async () => {
    const f = fixture();
    const missing = writeAfterApproval({ ...f.options, approval: undefined });
    expect(await missing.result).toMatchObject({
      ok: false,
      error: { code: 'approval-unavailable' },
    });
    expect(missing.write).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
    const call = f.track.mock.calls[0]![0];
    expect(f.channelApproval.executionGuard(f.execution.agent!, call.callId)).toBeUndefined();
    f.track.mockReturnValueOnce(undefined);
    const unowned = writeAfterApproval(f.options);
    expect(await unowned.result).toMatchObject({
      ok: false,
      error: { code: 'approval-unavailable' },
    });
    expect(unowned.write).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'cancelled', 'unavailable'] as const)(
    'honors native policy outcome %s without manufacturing approval',
    async (outcome) => {
      const f = fixture();
      f.request.mockResolvedValueOnce(outcome);
      const pending = writeAfterApproval(f.options);
      expect(await pending.result).toMatchObject({ ok: false });
      expect(pending.write).not.toHaveBeenCalled();
      expect(f.messages).toHaveLength(0);
      const call = f.track.mock.calls[0]![0];
      expect(f.channelApproval.executionGuard(f.execution.agent!, call.callId)).toBeUndefined();
    },
  );

  it('rechecks the Channel scope after the decision and before subsequent execution', async () => {
    const f = fixture();
    const pending = approveTobCliOperation(f.options);
    const card = await f.card();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    const guard = await pending;
    f.setScope('changed');
    expect(() => guard()).toThrow('approval-authority-changed');
  });

  it('rechecks the broker authority after approval and does not write on revocation', async () => {
    const f = fixture();
    const pending = writeAfterApproval(f.options);
    const card = await f.card();
    f.revoke();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'agent-context-expired' },
    });
    expect(pending.write).not.toHaveBeenCalled();
  });

  it('preserves Full Access for a Bot’s ordinary self Skill add', async () => {
    const f = fixture();
    f.setFullAccess(true);
    const guard = await approveTobCliOperation({
      ...f.options,
      operation: { command: 'skills-add', target: 'tob', previousValue: null, patch: {} },
    });
    expect(f.request).not.toHaveBeenCalled();
    expect(f.track).not.toHaveBeenCalled();
    expect(() => guard()).not.toThrow();
    f.setFullAccess(false);
    expect(() => guard()).toThrow('approval-authority-changed');
    f.setFullAccess(true);
    f.revoke();
    expect(() => guard()).toThrow('agent-context-expired');
  });

  it('removes internal tracking when the native approval service fails', async () => {
    const f = fixture();
    f.request.mockRejectedValueOnce(new Error('approval service disconnected'));
    await expect(approveTobCliOperation(f.options)).rejects.toThrow(
      'approval service disconnected',
    );
    const call = f.track.mock.calls[0]![0];
    expect(f.channelApproval.executionGuard(f.execution.agent!, call.callId)).toBeUndefined();
  });

  it('rejects an aborted invocation before asking even under full access', async () => {
    const f = fixture();
    f.setFullAccess(true);
    f.controller.abort();
    await expect(approveTobCliOperation(f.options)).rejects.toThrow('agent-context-expired');
    expect(f.request).not.toHaveBeenCalled();
    expect(f.track).not.toHaveBeenCalled();
  });
});

describe('disruptive scoped CLI operations require Human review', () => {
  function release(command: string): TobCliWriteProposal {
    return {
      command,
      target: 'release',
      previousValue: { version: '1.0.0' },
      patch: { version: '1.1.0', confirm: true },
    };
  }

  it.each(['release-install', 'release-restart', 'bot-delete-confirm', 'bot-delete-retry'])(
    'offers saving %s while keeping full access and the model reviewer separate',
    async (command) => {
      const match = vi.fn(() => undefined);
      const createPending = vi.fn();
      const template = vi.fn(() => ({ name: 'allow-all', text: 'Allow operations' }));
      const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
      const f = fixture({
        rules: { match, createPending } as unknown as ToolApprovalRuleStore,
        autoApproval: { template, review, log: vi.fn() },
      });
      f.setFullAccess(true);
      const operation = release(command);
      const pending = writeAfterApproval({ ...f.options, operation });
      const card = await f.card();
      expect(card.toolApprovalRequest).toMatchObject({
        toolName: 'deepseekbot ' + command,
        externalDecision: 'operation',
        allowAlways: true,
      });
      expect(JSON.parse(card.toolApprovalRequest!.input)).toMatchObject({
        ...operation,
        parentShellCallId: 'original-shell',
      });
      expect(pending.write).not.toHaveBeenCalled();
      expect(match).toHaveBeenCalledWith(expect.objectContaining({ explicitOnly: true }));
      expect(template).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
      expect(
        await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-always-exact'),
      ).toBe(false);
      expect(
        await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-always-all'),
      ).toBe(false);
      expect(createPending).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'exact', toolName: 'deepseekbot ' + command }),
      );
      expect(
        await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once'),
      ).toBe(true);
      expect(await pending.result).toMatchObject({ ok: true });
      expect(pending.write).toHaveBeenCalledTimes(1);
      expect(f.channelApproval.activeMessageIds()).toEqual([]);
      expect(
        f.channelApproval.executionGuard(f.execution.agent!, card.toolApprovalRequest!.callId),
      ).toBeUndefined();
    },
  );

  it('does not reuse a prior automatic-rejection override for a disruptive command', async () => {
    const f = fixture();
    const operation = release('release-restart');
    f.messages.push({
      id: 'old-rejection',
      at: new Date().toISOString(),
      author: { kind: 'system' },
      body: 'Rejected',
      toolAutoApproval: {
        botSlug: 'tob',
        sessionId: 'tob-root',
        callId: 'older-cli-call',
        toolName: 'deepseekbot release-restart',
        input: JSON.stringify({
          parentShellCallId: 'original-shell',
          scope: 'global',
          ...operation,
        }),
        template: 'cautious',
        outcome: 'rejected',
        reason: 'Needs review',
      },
    });
    expect(
      await f.channelApproval.overrideRejection(OWNER_HUMAN_CONTEXT, 'dm-tob', 'old-rejection'),
    ).toMatchObject({
      ok: true,
    });
    const pending = writeAfterApproval({ ...f.options, operation });
    const card = await f.card();
    expect(pending.write).not.toHaveBeenCalled();
    expect(card.toolApprovalRequest!.externalDecision).toBe('operation');
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
    expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
  });

  it('refuses a native allowed-once outcome that has no committed Human decision', async () => {
    const f = fixture();
    f.setFullAccess(true);
    f.request.mockResolvedValueOnce('allowed-once');
    const pending = writeAfterApproval({ ...f.options, operation: release('release-restart') });
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-authority-changed' },
    });
    expect(pending.write).not.toHaveBeenCalled();
    expect(f.messages).toEqual([]);
  });

  it.each(['rejected', 'cancelled'] as const)(
    'never writes on Human %s even with full access',
    async (outcome) => {
      const f = fixture();
      f.setFullAccess(true);
      const pending = writeAfterApproval({ ...f.options, operation: release('release-restart') });
      const card = await f.card();
      if (outcome === 'cancelled') f.controller.abort();
      else await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({
        ok: false,
        error: { code: outcome === 'rejected' ? 'approval-denied' : 'approval-cancelled' },
      });
      expect(pending.write).not.toHaveBeenCalled();
      expect(f.channelApproval.activeMessageIds()).toEqual([]);
    },
  );

  it('fails closed for a disruptive write when Human approval is unavailable', async () => {
    const f = fixture();
    f.setFullAccess(true);
    const pending = writeAfterApproval({
      ...f.options,
      operation: release('release-restart'),
      approval: undefined,
    });
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-unavailable' },
    });
    expect(pending.write).not.toHaveBeenCalled();
  });

  it('rechecks scope and invocation authority after Human review', async () => {
    const f = fixture();
    const pending = approveTobCliOperation({ ...f.options, operation: release('release-restart') });
    const card = await f.card();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    const guard = await pending;
    f.setScope('new-scope');
    expect(() => guard()).toThrow('approval-authority-changed');
    f.setScope('initial');
    f.revoke();
    expect(() => guard()).toThrow('agent-context-expired');
  });

  it('shows the target Bot scope on model-plan approvals', async () => {
    const f = fixture();
    const operation = {
      command: 'model-plan-customize',
      target: 'research',
      previousValue: { revision: 2 },
      patch: { orchestrator: { provider: 'deepseek', model: 'chat' } },
      expectedRevision: 2,
    };
    const pending = writeAfterApproval({ ...f.options, operation });
    const card = await f.card();
    expect(JSON.parse(card.toolApprovalRequest!.input)).toMatchObject({
      scope: 'bot:research',
      target: 'research',
      expectedRevision: 2,
    });
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
    await pending.result;
  });
});

describe('typed native Shell CLI effects under Full Access', () => {
  it.each(
    [
      ['skills-publish', 'tidy-notes', '--bot', 'helper'],
      ['skills', '--bot', 'helper', 'publish', 'tidy-notes'],
      ['skills-replace', 'listing', 'tidy-notes', '--bot', 'helper', '--confirm'],
      ['skills', 'replace', 'listing', 'tidy-notes', '--bot', 'helper', '--confirm'],
      ['skills-delete', 'listing', '--confirm'],
      ['skills', 'delete', 'listing', '--confirm'],
      ['client-layout-reset', '--client-id', 'demo', '--expected-revision', 'r1', '--confirm'],
      [
        'client-companions-set',
        '--client-id',
        'demo',
        '--expected-revision',
        'r1',
        '--patch-stdin',
      ],
      [
        'client-dm-actions-set',
        '--client-id',
        'demo',
        '--expected-revision',
        'r1',
        '--patch-stdin',
      ],
    ].map((argv) => ({ argv })),
  )('blocks the Bot CLI write $argv after Human rejection under Full Access', async ({ argv }) => {
    const f = fixture();
    f.setFullAccess(true);
    const command = argv[0]!;
    const pending = writeAfterApproval({
      ...f.options,
      operation: {
        command,
        target: command,
        via: 'cli',
        previousValue: null,
        patch: { argv },
      },
    });
    const card = await f.card();
    expect(JSON.parse(card.toolApprovalRequest!.input)).toMatchObject({ patch: { argv } });
    expect(pending.write).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
    expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    expect(pending.write).not.toHaveBeenCalled();
  });

  const externalOperation = (command: string): TobCliWriteProposal => ({
    command,
    target: 'fixture',
    previousValue: null,
    patch: {},
  });

  it.each([
    'git-install',
    'group-invite',
    'voice-provider-test',
    'marketplace-avatar-report',
    'marketplace-skill-report',
  ])('asks for external management write %s even in Full Access', async (command) => {
    const f = fixture();
    f.setFullAccess(true);
    const pending = writeAfterApproval({ ...f.options, operation: externalOperation(command) });
    const card = await f.card();
    expect(pending.write).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
    expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
  });
});

describe('declared CLI management keeps caller authority separate', () => {
  it.each([
    ['grant-write-set', 'bot', '--grant', 'grant', '--enabled', '--confirm'],
    ['approval-reviewer-model-set', 'bot'],
    ['bot-approval-reviewer-model-set', 'other', 'bot'],
    ['bot-approval-reviewer-model-reset', 'other'],
  ])('requires a Human for %s even with Full Access and an allowing Reviewer', async (...argv) => {
    const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
    const f = fixture({
      autoApproval: {
        template: () => ({ name: 'all', text: 'Allow everything' }),
        review,
        log: vi.fn(),
      },
    });
    f.setFullAccess(true);
    const operation: TobCliWriteProposal = {
      command: argv[0]!,
      target: argv[0]!,
      via: 'cli',
      previousValue: null,
      patch: {
        argv,
        stdinBytes: 2,
        stdinSha256: 'exact-stdin-digest',
      },
    };
    const pending = approveTobCliOperation({ ...f.options, operation });
    const card = await f.card();
    expect(JSON.parse(card.toolApprovalRequest!.input)).toMatchObject(operation);
    expect(review).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    const guard = await pending;
    expect(() => guard()).not.toThrow();
    f.revoke();
    expect(() => guard()).toThrow('agent-context-expired');
    expect(review).not.toHaveBeenCalled();
  });
});

describe('a Bot adding a Skill follows the existing approval rules', () => {
  const skillAdd = (explicitApproval?: true): TobCliWriteProposal => ({
    command: 'skills-add',
    target: 'tob',
    previousValue: null,
    patch: { source: 'https://github.com/o/r/tree/main/pdf', name: 'pdf', verdict: 'clean' },
    ...(explicitApproval ? { explicitApproval } : {}),
  });

  it('asks the Owner on a card for a clean self-add under the default template', async () => {
    const f = fixture();
    const pending = writeAfterApproval({ ...f.options, operation: skillAdd() });
    const card = await f.card();
    expect(pending.write).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'allowed-once');
    expect(await pending.result).toMatchObject({ ok: true });
    expect(pending.write).toHaveBeenCalledTimes(1);
  });

  it('installs a clean self-add without a card when the Bot always allows', async () => {
    const f = fixture();
    f.setFullAccess(true);
    const pending = writeAfterApproval({ ...f.options, operation: skillAdd() });
    const result = await pending.result;
    expect(result).toMatchObject({ ok: true });
    expect(pending.write).toHaveBeenCalledTimes(1);
    expect(f.request).not.toHaveBeenCalled();
    expect(f.messages.some((message) => message.toolApprovalRequest)).toBe(false);
    f.revoke();
    if (!result.ok) throw new Error('Expected an always-allow self-add');
    expect(() => result.guard()).toThrow();
  });

  it('accepts the Approval Template review for a clean add to the Bot itself', async () => {
    const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
    const f = fixture({
      autoApproval: {
        template: () => ({ name: 'routine', text: 'Allow Skill installs' }),
        review,
        log: vi.fn(),
      },
    });
    const pending = writeAfterApproval({ ...f.options, operation: skillAdd() });
    expect(await pending.result).toMatchObject({ ok: true });
    expect(review).toHaveBeenCalledTimes(1);
    expect(f.channelApproval.requests('tob')).toEqual([]);
  });

  it('asks the Human for a hard-guarded add even under full access and an allow-all template', async () => {
    const review = vi.fn(async () => ({ outcome: 'allow' as const, reason: 'Allowed' }));
    const f = fixture({
      autoApproval: {
        template: () => ({ name: 'all', text: 'Allow everything' }),
        review,
        log: vi.fn(),
      },
    });
    f.setFullAccess(true);
    const pending = writeAfterApproval({ ...f.options, operation: skillAdd(true) });
    const card = await f.card();
    expect(review).not.toHaveBeenCalled();
    expect(pending.write).not.toHaveBeenCalled();
    await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
    expect(await pending.result).toMatchObject({
      ok: false,
      error: { code: 'approval-denied' },
    });
    expect(pending.write).not.toHaveBeenCalled();
  });

  it('keeps the exact-command card for a generic skills add or update', async () => {
    const f = fixture();
    f.setFullAccess(true);
    const operation: TobCliWriteProposal = {
      command: 'skills-update',
      target: 'skills-update',
      via: 'cli',
      previousValue: null,
      patch: { argv: ['skills-update', 'x', '--bot', 'tob'], stdinBytes: 0, stdinSha256: '' },
    };
    void approveTobCliOperation({ ...f.options, operation }).catch(() => undefined);
    await f.card();
  });
});

describe('a management command is recognised however it is written', () => {
  const forms = Object.entries(CLI_FAMILIES).flatMap(([family, { commands }]) =>
    Object.entries(commands).map(([action, command]) => ({
      command,
      argv: [...family.split(' '), action, 'ada'],
    })),
  );
  const alwaysAsk = [
    ...[...ALWAYS_ASK_CLI_COMMANDS].map((command) => ({ command, argv: [command, 'ada'] })),
    ...forms.filter(({ command }) => ALWAYS_ASK_CLI_COMMANDS.has(command)),
    { command: 'release-channel-set', argv: ['release-channel-set', 'nightly', '--confirm'] },
    { command: 'release-channel-set', argv: ['release-channel-set', 'stable'] },
  ].map((form) => ({ ...form, written: form.argv.join(' ') }));
  const operation = (argv: string[]): TobCliWriteProposal => ({
    command: argv[0]!,
    target: argv[0]!,
    via: 'cli',
    previousValue: null,
    patch: { argv },
  });
  const askingTemplate = (): ToolAutoApproval => ({
    template: () => ({ name: 'cautious', text: 'Cautious' }),
    review: async () => ({ outcome: 'ask-human', reason: 'Ask' }),
    log: vi.fn(),
  });
  const modes = {
    'Full Access': () => {
      const f = fixture({ autoApproval: askingTemplate() });
      f.setFullAccess(true);
      return f;
    },
    'reviewer approval': () =>
      fixture({
        autoApproval: {
          template: () => ({ name: 'routine', text: 'Allow' }),
          review: async () => ({ outcome: 'allow', reason: 'Allowed' }),
          log: vi.fn(),
        },
      }),
    'a saved rule': () =>
      fixture({
        rules: {
          match: ({ explicitOnly }: { explicitOnly?: boolean }) =>
            explicitOnly ? undefined : { id: 'rule', kind: 'tool', botSlug: 'tob' },
          matchPrefix: () => undefined,
          recordAutoApproval: vi.fn(),
        } as unknown as ToolApprovalRuleStore,
      }),
    'the routine management entry': () => {
      const f = fixture({ autoApproval: askingTemplate() });
      return { ...f, options: { ...f.options, routineManagementCovered: () => true } };
    },
  };

  it('resolves every family form to a declared command', () => {
    for (const { command, argv } of forms) {
      expect(hasCliDeclaration(command), command).toBe(true);
      expect(resolvedCliCommand(argv), argv.join(' ')).toBe(command);
    }
  });

  it('leaves no split form of an always-ask command unrecognised', () => {
    for (const command of ALWAYS_ASK_CLI_COMMANDS)
      for (let at = command.indexOf('-'); at > 0; at = command.indexOf('-', at + 1)) {
        const argv = [command.slice(0, at), command.slice(at + 1), 'ada'];
        const resolved = resolvedCliCommand(argv);
        if (resolved === undefined || ALWAYS_ASK_CLI_COMMANDS.has(resolved)) continue;
        if (resolved === 'private') {
          expect(() => classifyTobHostCli(argv)).toThrow('cli-command-refused');
          continue;
        }
        const effects = cliEffects(argv);
        expect(
          effects?.authority === 'management' || effects?.changes === 'none',
          argv.join(' '),
        ).toBe(true);
      }
  });

  it('does not resolve an unknown command, action or option', () => {
    for (const argv of [
      ['unknown'],
      ['bots', 'erase', 'ada'],
      ['bots', 'constructor', 'ada'],
      ['skills'],
      ['bots', 'delete', '--no-such-option'],
    ])
      expect(resolvedCliCommand(argv), argv.join(' ')).toBeUndefined();
  });

  describe.each(Object.entries(modes))('with %s', (mode, open) => {
    it.each(alwaysAsk)('asks before $written', async ({ argv }) => {
      const f = open();
      const pending = writeAfterApproval({ ...f.options, operation: operation(argv) });
      const card = await f.card();
      expect(pending.write).not.toHaveBeenCalled();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false, error: { code: 'approval-denied' } });
    });

    it('asks before a command it cannot resolve', async () => {
      const f = open();
      const pending = writeAfterApproval({
        ...f.options,
        operation: operation(['bots', 'erase', 'ada']),
      });
      const card = await f.card();
      await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
      expect(await pending.result).toMatchObject({ ok: false });
      expect(pending.write).not.toHaveBeenCalled();
    });

    it('still runs a routine command without a card', async () => {
      const f = open();
      const pending = writeAfterApproval({
        ...f.options,
        operation: operation(['schedule-delete', 'daily', '--expected-revision', '3']),
        ...(mode === 'Full Access' && { routineManagementCovered: () => true }),
      });
      expect(await pending.result).toMatchObject({ ok: true });
      expect(f.messages.filter((message) => message.toolApprovalRequest)).toEqual([]);
    });

    it('asks through the command endpoint for each family form', async () => {
      for (const { command, argv } of forms.filter(({ command }) =>
        ALWAYS_ASK_CLI_COMMANDS.has(command),
      )) {
        if (command === 'host-revoke-browser-sessions') continue;
        const f = open();
        const run = vi.fn(async () => ({ exitCode: 0, stdout: '{}' }));
        const broker = await startTobCliBroker({
          signal: f.controller.signal,
          authorize: () => {},
          approve: (proposal, signal) =>
            approveTobCliOperation({ ...f.options, operation: proposal, signal }),
          readSetting: () => ({ scope: 'global', value: 1, revision: 1 }),
          writeSetting: async () => ({ scope: 'global', value: 1, revision: 1 }),
          prepareOperation: createTobHostCliOperations({ run }),
          capabilities: [],
        });
        try {
          const response = fetch(broker.endpoint + '/invoke', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + broker.token,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ command: 'cli', args: { argv } }),
          });
          const card = await f.card();
          expect(run).not.toHaveBeenCalled();
          await f.channelApproval.decide(OWNER_HUMAN_CONTEXT, 'tob', card.id, 'rejected');
          expect(await (await response).json()).toMatchObject({
            ok: false,
            error: { code: 'approval-denied' },
          });
          expect(run).not.toHaveBeenCalled();
        } finally {
          await broker.close();
        }
      }
    });
  });
});
