import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { afterEach, expect, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import { createCore, type BotHarnessCore } from '../src/plugin.js';
import { ChannelUserQuestions, type TimedQuestionPort } from '../src/channels/user-questions.js';
import { createDshImProvider, type DshImOutboundService } from '../src/messaging/dsh-im.js';
import {
  MessagingProviderError,
  type MessagingQuestionAction,
  type MessagingInboundEvent,
} from '../src/messaging/provider.js';
import { createTempRoot } from './helpers.js';
import { createBridgeMethods } from '../src/bridge/methods.js';

export const fingerprint = 'a'.repeat(64);
const cores: BotHarnessCore[] = [];
export const owners: ChannelUserQuestions[] = [];
afterEach(async () => {
  for (const owner of owners.splice(0)) owner.close();
  for (const core of cores.splice(0)) {
    core.externalMessaging.close();
    await core.runtime.close();
    core.operationalDatabase.close();
  }
});
export function questionOwner(core: BotHarnessCore, timed?: TimedQuestionPort) {
  const owner = new ChannelUserQuestions(
    core.channels,
    core.ownership,
    undefined,
    undefined,
    undefined,
    timed,
  );
  owners.push(owner);
  return owner;
}
export async function fixture(textOnly = false, timed?: TimedQuestionPort) {
  const core = createCore({ dshHome: createTempRoot('bh-lark-question-') });
  cores.push(core);
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, 'ada', 'Ada');
  let receiver: Parameters<NonNullable<DshImOutboundService['consumeInbound']>>[1] | undefined;
  let fail: 'none' | 'known' | 'unknown' = 'none';
  const cards = vi.fn<NonNullable<DshImOutboundService['questionCardChecked']>>(
    async (_bot, route, card, input) => {
      expect(input.beforeSend?.()).toBe(true);
      if (fail !== 'none')
        throw new MessagingProviderError('simulated', fail === 'known' ? 'not-started' : 'unknown');
      return input.update
        ? { updated: true }
        : {
            sent: true,
            receipt: {
              version: 1,
              messageId: 'om_' + card.requestId,
              conversationId: route.conversationId,
            },
          };
    },
  );
  let sent = 0;
  const replies = vi.fn<NonNullable<DshImOutboundService['replyChecked']>>(
    async (_bot, _route, _text, input) => {
      expect(input.beforeSend?.()).toBe(true);
      return textOnly
        ? {
            sent: true,
            receipt: {
              version: 1,
              messageId: `om_text_${++sent}`,
              conversationId: _route.conversationId,
            },
          }
        : { sent: true };
    },
  );
  const host: DshImOutboundService = {
    contractVersion: 1,
    approvalCardVersion: 1,
    ...(textOnly ? { replyReceiptVersion: 1 as const } : { questionCardVersion: 1 as const }),
    replyFenceVersion: 1,
    listBots: async () => [{ botId: 'lark-qa', channel: 'feishu' }],
    listTargets: async () => [],
    describeBot: async (botId) => ({
      version: 1,
      botId,
      channel: 'feishu',
      connected: true,
      account: { fingerprint, name: 'QA Lark' },
      capabilities: [
        'proactive-text-checked',
        'exclusive-text-consumer',
        'reply-text-checked',
        'approval-card-checked',
        'approval-card-update-checked',
        'approval-action-consumer',
        'question-card-checked',
        'question-card-update-checked',
        'question-action-consumer',
      ],
    }),
    sendChecked: async () => ({ sent: true }),
    replyChecked: replies,
    approvalCardChecked: async () => ({ sent: true }),
    ...(textOnly ? {} : { questionCardChecked: cards }),
    consumeInbound: async (_bot, input) => {
      receiver = input;
      return () => {};
    },
  };
  core.externalMessaging.register(createDshImProvider(host)!);
  await core.externalMessaging.identity('ada', {
    kind: 'bind',
    providerId: 'dsh-im/feishu',
    accountRef: 'lark-qa',
    fingerprint,
  });
  await vi.waitFor(() => expect(receiver).toBeDefined());
  const event: MessagingInboundEvent = {
    version: 1,
    channel: 'feishu',
    botId: 'lark-qa',
    fingerprint,
    eventId: 'pair',
    messageId: 'om_pair',
    actor: { kind: 'user', id: 'ou_alice', name: 'Alice QA' },
    conversation: { kind: 'dm', id: 'oc_private' },
    mentions: [],
    mentionedAccount: false,
    at: new Date().toISOString(),
    text: '/pair',
    reply: { messageId: 'om_pair', conversationId: 'oc_private', actorId: 'ou_alice' },
    replay: { kind: 'provider-redelivery', resumeCursor: false, gapPossible: true },
  };
  await receiver!.onEvent(event, { signal: receiver!.signal });
  const pairing = core.externalMessaging.pairing.list('ada')[0]!;
  const approved = core.externalMessaging.pairing.review('ada', {
    id: pairing.id,
    expectedRevision: 1,
    kind: 'approve',
    capabilities: ['answer'],
  });
  await core.externalMessaging.approvals.setRoute('ada', pairing.id, 0);
  const sessionId = 'bh-question-qa';
  core.ownership.claim({
    sessionId,
    botSlug: 'ada',
    rootRole: 'orchestrator',
    at: new Date().toISOString(),
  });
  const agent = { session: { id: sessionId, header: { cwd: process.cwd() } } } as Agent;
  const owner = questionOwner(core, timed);
  core.externalMessaging.questions.attach(owner, core.channels);
  const management = createBridgeMethods(OWNER_HUMAN_CONTEXT, {
    registry: core.registry,
    states: core.states,
    channels: core.channels,
    ownership: core.ownership,
    roster: core.roster,
    externalMessaging: core.externalMessaging,
  });
  const start = async (
    questions: AskUserQuestionItem[] = [
      {
        id: 'choice',
        question: 'Choose a branch',
        options: [
          { label: 'main', description: 'Current' },
          { label: 'qa', description: 'Test' },
        ],
      },
    ],
  ) => {
    const previous = new Set(
      core.externalMessaging.questions.snapshot('ada').map((value) => value.id),
    );
    const answer = owner.ask({
      agent,
      questions,
      ...(timed
        ? {
            signal: new AbortController().signal,
            wait: { callId: ToolCallId('call-1'), timed: true },
          }
        : {}),
    });
    void answer.catch(() => undefined);
    await vi.waitFor(() =>
      expect(
        core.externalMessaging.questions
          .snapshot('ada')
          .some((d) => !previous.has(d.id) && d.delivery !== 'pending' && d.delivery !== 'sending'),
      ).toBe(true),
    );
    const delivery = core.externalMessaging.questions.snapshot('ada')[0]!;
    await vi.waitFor(() =>
      expect(
        core.externalMessaging.questions.snapshot('ada').find((d) => d.id === delivery.id)
          ?.delivery,
      ).not.toMatch(/pending|sending/),
    );
    return { answer, delivery };
  };
  const action = (id: string, changes: Partial<MessagingQuestionAction> = {}) =>
    receiver!.onAction!(
      {
        version: 1,
        channel: 'feishu',
        botId: 'lark-qa',
        fingerprint,
        actorId: 'ou_alice',
        conversationId: 'oc_private',
        messageId: 'om_' + id,
        requestId: id,
        action: 'answer',
        values: [{ selected: [0] }],
        ...changes,
      },
      { signal: receiver!.signal },
    );
  const text = (
    text: string,
    parentId?: string,
    from: {
      actorId?: string;
      conversation?: MessagingInboundEvent['conversation'];
      mentions?: MessagingInboundEvent['mentions'];
    } = {},
  ) => {
    const messageId = crypto.randomUUID();
    const conversation = from.conversation ?? event.conversation;
    const actorId = from.actorId ?? event.actor.id;
    return receiver!.onEvent(
      {
        ...event,
        eventId: crypto.randomUUID(),
        messageId,
        text,
        actor: { ...event.actor, id: actorId },
        conversation,
        ...(from.mentions ? { mentions: from.mentions, mentionedAccount: true } : {}),
        reply: {
          messageId,
          conversationId: conversation.id,
          actorId,
          ...(parentId ? { parentId } : {}),
        },
      },
      { signal: receiver!.signal },
    );
  };
  return {
    core,
    owner,
    cards,
    replies,
    approved,
    start,
    action,
    text,
    host,
    agent,
    management,
    failure(value: typeof fail) {
      fail = value;
    },
  };
}
