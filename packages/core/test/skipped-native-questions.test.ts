import { describe, expect, it, vi } from 'vitest';

import { ChannelUserQuestions, type TimedQuestionPort } from '../src/channels/user-questions.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createBotStateTracker } from '../src/state/bot-state.js';

import { channelId, fixture, questions, sessionId } from './fixtures/user-questions.js';

const several: { id: string; question: string; options: { label: string }[] }[] = [
  questions[0]!,
  { id: 'release-route', question: 'Which channel?', options: [{ label: 'Canary' }] },
];
const skippedAnswers = [
  {
    name: 'every question',
    answers: [
      { id: 'memory-branch', selected: [] },
      { id: 'release-route', selected: [] },
    ],
    body: 'Skipped / 已跳过',
  },
  {
    name: 'one of several questions',
    answers: [
      { id: 'memory-branch', selected: ['main'] },
      { id: 'release-route', selected: [] },
    ],
    body: 'main\nSkipped / 已跳过',
  },
];
const resolutionsOf = (state: ReturnType<typeof fixture>) =>
  state.channels.readMessages(channelId).filter((item) => item.userQuestionResolution);

function nativePort(native: () => ReturnType<TimedQuestionPort['read']>) {
  return {
    read: vi.fn(() => native()),
    answer: vi.fn(() => 'accepted' as const),
  } satisfies TimedQuestionPort;
}

async function askUntilDeadline(state: ReturnType<typeof fixture>) {
  const controller = new AbortController();
  const wait = state.answerer.ask({
    agent: state.agent,
    questions: several,
    signal: controller.signal,
    wait: { callId: 'original', timed: true },
  } as Parameters<ChannelUserQuestions['ask']>[0]);
  void wait.catch(() => undefined);
  await vi.waitFor(() => expect(state.channels.readMessages(channelId)).toHaveLength(1));
  controller.abort(Object.assign(new Error('native deadline'), { code: 'ASK_TIMED_OUT' }));
  return state.channels.readMessages(channelId)[0]!.id;
}

describe('questions skipped in the DSH question panel', () => {
  it.each(skippedAnswers)(
    'clears the waiting count after DSH records $name as skipped',
    async ({ answers, body }) => {
      let native: ReturnType<TimedQuestionPort['read']> = { state: 'open' };
      const port = nativePort(() => native);
      const state = fixture('orchestrator', port);
      const id = await askUntilDeadline(state);
      native = { state: 'continued' };
      await state.answerer.reconcileSession(sessionId);
      expect(state.states.snapshot('ada').attention?.questionCount).toBe(1);

      native = { state: 'answered', answer: { answers } };
      await state.answerer.reconcileSession(sessionId);
      await state.answerer.reconcileSession(sessionId);
      expect(state.states.snapshot('ada').attention).toBeUndefined();
      expect(state.answerer.status('ada', id)).toBe('answered');
      expect(resolutionsOf(state)).toMatchObject([
        {
          author: { kind: 'system' },
          body,
          format: 'text',
          userQuestionResolution: { requestMessageId: id, state: 'answered', answers },
        },
      ]);
    },
  );

  it.each(skippedAnswers)(
    'clears a card already stuck after $name was skipped, and keeps it clear after another restart',
    async ({ answers }) => {
      const port = nativePort(() => ({ state: 'answered', answer: { answers } }));
      const state = fixture('orchestrator', port);
      await state.channels.appendMessage(OWNER_HUMAN_CONTEXT, channelId, {
        id: 'stuck-card',
        at: new Date().toISOString(),
        author: { kind: 'bot', slug: 'ada' },
        body: 'stuck',
        userQuestionRequest: { sessionId, callId: 'original', questions: several },
      });
      const cards = [{ channelId, messageId: 'stuck-card' }];
      await state.answerer.recover(cards);
      expect(state.states.snapshot('ada').attention).toBeUndefined();
      state.answerer.close();

      const states = createBotStateTracker();
      const restarted = new ChannelUserQuestions(
        state.channels,
        state.ownership,
        () => false,
        vi.fn(),
        (slug, count) => states.setQuestionCount(slug, count),
        port,
      );
      await restarted.recover(cards);
      expect(states.snapshot('ada').attention).toBeUndefined();
      expect(restarted.status('ada', 'stuck-card')).toBe('answered');
      expect(resolutionsOf(state)).toHaveLength(1);
      restarted.close();
    },
  );

  it('still refuses a skipped question submitted from the Tobs card', async () => {
    const port = nativePort(() => ({ state: 'continued' }));
    const state = fixture('orchestrator', port);
    const id = await askUntilDeadline(state);
    for (const { answers } of skippedAnswers)
      expect(await state.answerer.answer('ada', id, { answers }, OWNER_HUMAN_CONTEXT)).toBe(false);
    expect(port.answer).not.toHaveBeenCalled();
    expect(state.answerer.status('ada', id)).toBe('pending');
    expect(state.states.snapshot('ada').attention?.questionCount).toBe(1);
  });
});
