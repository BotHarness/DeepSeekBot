import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import fc from 'fast-check';
import { expect, it, vi } from 'vitest';

import type { ChannelMessage } from '../src/channels/channel.js';
import type { ChannelStore } from '../src/channels/store.js';
import { attachOperationalModule } from '../src/database/owner.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createCore } from '../src/plugin.js';
import type { SessionOwnership } from '../src/sessions/ownership.js';
import { TeamError } from '../src/team-policy/error.js';
import type { ApprovalAuthority } from '../src/team/approval-contract.js';
import {
  createToolApprovalRuleStore,
  type ToolApprovalRule,
} from '../src/workspaces/tool-approval-rules.js';
import { ChannelToolApproval } from '../src/workspaces/tool-approval.js';
import { createTempRoot } from './helpers.js';

type Decision = 'allowed-once' | 'allowed-always-tool' | 'rejected';
type Operation =
  | { op: 'ask'; call: number; prepares: boolean }
  | { op: 'abort'; call: number }
  | { op: 'prepared'; ready: boolean }
  | { op: 'decide'; call: number; decision: Decision; stops: boolean }
  | { op: 'stop-session' | 'revoke-grant' | 'revoke-rules' | 'lose-authority' | 'gain-authority' };
interface Call {
  id: string;
  scope: string;
  prepares: boolean;
  controller: AbortController;
  ended?: true;
  outcome?: string;
  answered: Array<{ decision: Decision; due: boolean; live: boolean; accepted?: boolean }>;
}

const BOT = 'ada';
const LIMIT_MS = Number(process.env.APPROVAL_OPERATIONS_LIMIT_MS ?? 45_000);
const SESSION = 'botharness-assignment-test';
const call = fc.nat(2);
const operations: fc.Arbitrary<Operation[]> = fc.array(
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.record({ op: fc.constant('ask' as const), call, prepares: fc.boolean() }),
    },
    {
      weight: 6,
      arbitrary: fc.record({
        op: fc.constant('decide' as const),
        call,
        decision: fc.constantFrom<Decision>('allowed-once', 'allowed-always-tool', 'rejected'),
        stops: fc.boolean(),
      }),
    },
    {
      weight: 4,
      arbitrary: fc.record({ op: fc.constant('prepared' as const), ready: fc.boolean() }),
    },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('abort' as const), call }) },
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constantFrom(
          'stop-session' as const,
          'revoke-grant' as const,
          'revoke-rules' as const,
          'lose-authority' as const,
          'gain-authority' as const,
        ),
      }),
    },
  ),
  { minLength: 1, maxLength: 24 },
);

vi.setConfig({ testTimeout: LIMIT_MS + 45_000 });

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

it('an approval runs a tool only on a live Human decision and records what happened', async () => {
  const core = createCore({ dshHome: createTempRoot('bh-approval-operations-') });
  core.registry.create({ slug: BOT, displayName: 'Ada' });
  core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, BOT, 'Ada');
  const rules = createToolApprovalRuleStore(
    attachOperationalModule(core.operationalDatabase, 'tool-approval-rules'),
  );
  let grants = 0;

  async function drive(plan: Operation[]) {
    let scope = `grant-${++grants}`;
    const messages: ChannelMessage[] = [];
    const preparing: Array<(ready: boolean) => void> = [];
    let authorized = true;
    const channels: ChannelStore = {
      ...core.channels,
      async appendMessage(...input) {
        const message = await core.channels.appendMessage(...input);
        if (message !== undefined) messages.push(message);
        return message;
      },
    };
    const approvals: ApprovalAuthority = {
      requireRequest() {
        if (!authorized) throw new TeamError('permission-required');
      },
      decider: ({ humanId }) => ({ humanId }),
    };
    const ownership = {
      resolve: (sessionId: string) => ({ sessionId, botSlug: BOT, rootRole: 'assignment' }),
    } as unknown as SessionOwnership;
    const broker = new ChannelToolApproval(
      channels,
      ownership,
      rules,
      () => scope,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      approvals,
    );
    const calls: Call[] = [];
    const slots: Array<Call | undefined> = [];
    const agent = { session: { id: SESSION, header: { cwd: '/tmp/project' } } } as Agent;
    const isLiveRule = ({ scopeKey, revokedAt }: ToolApprovalRule) =>
      scopeKey === scope && revokedAt === undefined;
    const requestOf = ({ id }: Call) =>
      messages.find(({ toolApprovalRequest }) => toolApprovalRequest?.callId === id);
    const decisionsOf = (made: Call) =>
      messages.filter(
        ({ toolApprovalDecision }) =>
          toolApprovalDecision?.requestMessageId === requestOf(made)?.id &&
          toolApprovalDecision !== undefined,
      );

    function endWaiting() {
      for (const made of calls) if (made.outcome === undefined) made.ended = true;
    }
    function stopSession() {
      endWaiting();
      broker.closeSessions([SESSION]);
    }

    async function apply(step: Operation) {
      if (step.op === 'ask') {
        if (slots[step.call] !== undefined && slots[step.call]!.outcome === undefined) return;
        const controller = new AbortController();
        const made: Call = {
          id: `call-${calls.length}`,
          scope,
          prepares: step.prepares,
          controller,
          answered: [],
        };
        calls.push(made);
        slots[step.call] = made;
        broker.track(
          {
            agent,
            name: 'bash',
            callId: made.id,
            arguments: { command: `echo ${made.id}` },
            token: Symbol(made.id),
            signal: controller.signal,
          } as unknown as ToolExecution,
          'operation',
          false,
          undefined,
          undefined,
          step.prepares
            ? { beforeApprove: () => new Promise((resolve) => preparing.push(resolve)) }
            : undefined,
        );
        void broker
          .ask({ agent, toolName: 'bash', callId: made.id, signal: controller.signal })
          .then((outcome) => (made.outcome = outcome ?? 'untracked'));
      } else if (step.op === 'decide') {
        const made = slots[step.call];
        const request = made && requestOf(made);
        if (made === undefined || request === undefined) return;
        const due =
          authorized &&
          made.outcome === undefined &&
          made.ended !== true &&
          made.answered.every(({ accepted }) => accepted !== undefined) &&
          (step.decision !== 'allowed-once' || !made.prepares);
        const answer: Call['answered'][number] = { decision: step.decision, due, live: due };
        made.answered.push(answer);
        void broker.decide(OWNER_HUMAN_CONTEXT, BOT, request.id, step.decision).then(
          (accepted) => {
            answer.accepted = accepted;
            answer.live ||= authorized && made.ended !== true;
          },
          (error: unknown) => {
            if (!(error instanceof TeamError)) throw error;
            answer.accepted = false;
          },
        );
        if (step.stops) stopSession();
      } else if (step.op === 'prepared') {
        preparing.shift()?.(step.ready);
      } else if (step.op === 'lose-authority' || step.op === 'gain-authority') {
        authorized = step.op === 'gain-authority';
      } else if (step.op === 'abort') {
        const made = slots[step.call];
        if (made === undefined || made.outcome !== undefined) return;
        made.ended = true;
        made.controller.abort();
      } else if (step.op === 'revoke-rules') {
        for (const rule of rules.list(BOT)) rules.revoke(BOT, rule.id);
      } else if (step.op === 'stop-session') {
        stopSession();
      } else {
        endWaiting();
        scope = `grant-${++grants}`;
        broker.cancelInvalid();
      }
      await settled();
    }

    function check(quiet: boolean) {
      for (const made of calls) {
        const accepted = made.answered.filter((answer) => answer.accepted);
        const recorded = decisionsOf(made).map(
          ({ toolApprovalDecision }) => toolApprovalDecision!.outcome,
        );
        const context = JSON.stringify({ made, recorded });
        expect(
          made.answered.every((answer) => !answer.due || answer.accepted),
          `refused a valid decision ${context}`,
        ).toBe(true);
        expect(accepted.length, `accepted twice ${context}`).toBeLessThan(2);
        expect(recorded.length, `recorded twice ${context}`).toBeLessThan(2);
        if (made.outcome === undefined) {
          expect(accepted, `accepted but still waiting ${context}`).toEqual([]);
          expect(recorded, `recorded while still waiting ${context}`).toEqual([]);
          expect(made.ended && quiet, `still waiting after it ended ${context}`).not.toBe(true);
          continue;
        }
        expect(
          accepted.every(({ live }) => live),
          `accepted without a live request and authority ${context}`,
        ).toBe(true);
        const runs = broker.validAfterDecision(agent, made.id);
        if (made.outcome === 'allowed-once' && runs)
          expect(
            made.scope === scope &&
              (accepted.length > 0 ? authorized : rules.list(BOT).some(isLiveRule)),
            `can still run ${context}`,
          ).toBe(true);
        if (requestOf(made) === undefined) continue;
        const [answer] = accepted;
        const expected =
          answer === undefined
            ? ['cancelled', 'unavailable']
            : [answer.decision === 'rejected' ? 'rejected' : 'allowed-once'];
        expect(expected, `outcome differs from the decision ${context}`).toContain(made.outcome);
        expect(recorded, `the Channel records another decision ${context}`).toEqual(
          answer === undefined ? [] : [answer.decision],
        );
      }
      const saved = calls.filter(({ answered }) =>
        answered.some((answer) => answer.accepted && answer.decision === 'allowed-always-tool'),
      ).length;
      expect(rules.list(BOT).filter(isLiveRule).length).toBeLessThanOrEqual(saved);
    }

    try {
      for (const step of plan) {
        await apply(step);
        check(false);
      }
      while (preparing.length > 0) {
        preparing.shift()!(true);
        await settled();
      }
      check(true);
      const waiting = calls.filter(({ outcome }) => outcome === undefined);
      expect(broker.requests(BOT).map(({ callId }) => callId)).toEqual(waiting.map(({ id }) => id));
    } finally {
      broker.close();
    }
  }

  await fc.assert(fc.asyncProperty(operations, drive), {
    numRuns: Number(process.env.APPROVAL_OPERATIONS_RUNS ?? 300),
    interruptAfterTimeLimit: LIMIT_MS,
    markInterruptAsFailure: true,
    examples: [
      [
        [
          { op: 'ask', call: 0, prepares: true },
          { op: 'decide', call: 0, decision: 'allowed-once', stops: false },
          { op: 'lose-authority' },
          { op: 'prepared', ready: true },
        ],
      ],
      [
        [
          { op: 'ask', call: 0, prepares: false },
          { op: 'decide', call: 0, decision: 'allowed-once', stops: true },
        ],
      ],
    ],
    ...(process.env.APPROVAL_OPERATIONS_SEED === undefined
      ? {}
      : { seed: Number(process.env.APPROVAL_OPERATIONS_SEED) }),
  });
});
