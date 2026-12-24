import { afterEach, expect, vi, type Mock } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval';
import type { ChannelMessage, ChannelRecord } from '../../src/channels/channel.js';
import type { ChannelStore } from '../../src/channels/store.js';
import type { SessionOwnership } from '../../src/sessions/ownership.js';
import { approveTobCliOperation } from '../../src/features/tob/cli-approval.js';
import type { TobCliWriteProposal } from '../../src/features/tob/cli-broker.js';
import { TobError } from '../../src/tob/service.js';
import { ChannelToolApproval, type ToolAutoApproval } from '../../src/workspaces/tool-approval.js';
import type { ToolApprovalRuleStore } from '../../src/workspaces/tool-approval-rules.js';
import { recordAppend } from '../helpers.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((close) => close());
});

export function fixture(policy?: {
  rules?: ToolApprovalRuleStore;
  autoApproval?: ToolAutoApproval;
}) {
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

export function writeAfterApproval(options: Parameters<typeof approveTobCliOperation>[0]) {
  const write: Mock<() => void> = vi.fn<() => void>();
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
