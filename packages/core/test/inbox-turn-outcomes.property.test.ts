import { cpSync } from 'node:fs';

import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { attachOperationalModule } from '../src/database/owner.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createCore } from '../src/plugin.js';
import type { OrchestratorAgentRun, SourceEventAttemptState } from '../src/runtime/bot-runtime.js';
import { createTempRoot } from './helpers.js';

type Arrival = 'dm' | 'mention' | 'report' | 'failure';
interface Outcome {
  end: 'finish' | 'fail' | 'stop' | 'host-dies';
  sideEffect: boolean;
}
interface Wake {
  arrivals: Arrival[];
  outcomes: Outcome[];
}
interface Turn extends Outcome {
  text: string;
}
interface Item {
  id: string;
  kind: Arrival;
}

const AT = '2026-12-05T00:00:00.000Z';
const BOT = 'ada';
const FINISH: Outcome = { end: 'finish', sideEffect: false };
const CONTINUED = 'stopped before it finished because the Host restarted';

const wakes: fc.Arbitrary<Wake[]> = fc.array(
  fc.record({
    arrivals: fc.array(fc.constantFrom<Arrival>('dm', 'mention', 'report', 'failure'), {
      minLength: 1,
      maxLength: 4,
    }),
    outcomes: fc.array(
      fc.record({
        end: fc.constantFrom<Outcome['end']>('finish', 'fail', 'stop', 'host-dies'),
        sideEffect: fc.boolean(),
      }),
      { maxLength: 3 },
    ),
  }),
  { minLength: 1, maxLength: 4 },
);

const homes = () => createTempRoot('botharness-turn-outcomes-');

function copyHome(from: string) {
  const to = homes();
  cpSync(from, to, { recursive: true });
  return to;
}

const NO_MEMORY_CHANGE = {
  change: undefined,
  repositoryRoot: '',
  repositoryIdentity: '',
  observationJson: '{}',
};
const NO_ASSIGNMENTS = {
  async runAssignment() {},
  requestAssignment(): never {
    throw new Error('No Assignment expected');
  },
  async close() {},
};

async function createTemplate() {
  const home = homes();
  const core = createCore({
    dshHome: home,
    agents: { ...NO_ASSIGNMENTS, async runOrchestrator() {} },
  });
  core.registry.create({ slug: BOT, displayName: 'Ada' });
  const dm = core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, BOT, 'Ada')!.id;
  const group = core.channels.createGroup(OWNER_HUMAN_CONTEXT, { name: 'Team', members: [BOT] }).id;
  await core.runtime.close();
  core.operationalDatabase.close();
  return { home, dm, group };
}

async function drive(plan: Wake[], template: Awaited<ReturnType<typeof createTemplate>>) {
  const { dm, group } = template;
  let home = copyHome(template.home);
  let survivor: string | undefined;
  let arrived: Promise<void> = Promise.resolve();
  let outcomes: Outcome[] = [];
  const turns: Turn[] = [];
  const items: Item[] = [];

  function open() {
    let stopTurn: (() => void) | undefined;
    let running: string | undefined;
    let dead = false;
    const host = createCore({
      dshHome: home,
      agents: {
        ...NO_ASSIGNMENTS,
        async runOrchestrator(run: OrchestratorAgentRun) {
          if (dead) throw new Error('The Host is gone');
          const outcome = outcomes.shift() ?? FINISH;
          turns.push({ ...outcome, text: run.message + run.inbox.split('[Open Inbox]')[0] });
          await arrived;
          run.inputAccepted?.();
          if (outcome.sideEffect)
            await run.channels.send({ channelId: dm, body: `Note ${turns.length}.` });
          if (outcome.end === 'finish') return;
          if (outcome.end === 'stop') {
            running = run.sessionId;
            const stopped = new Promise<void>((resolve) => (stopTurn = resolve));
            void host.runtime.stopAllSessions!(BOT);
            await stopped;
            running = undefined;
          }
          if (outcome.end === 'host-dies') {
            dead = true;
            survivor = copyHome(home);
          }
          throw new Error(`The turn ended: ${outcome.end}`);
        },
        stopOrchestratorTurn() {
          stopTurn?.();
          return running;
        },
      },
      scheduleMemoryObservation() {},
    });
    const { memory } = host;
    vi.spyOn(memory, 'prepareTurnAsync').mockResolvedValue(undefined);
    vi.spyOn(memory, 'preparedObservation').mockReturnValue(NO_MEMORY_CHANGE);
    vi.spyOn(memory, 'reconcileTurnAsync').mockResolvedValue([]);
    vi.spyOn(memory, 'abortTurnAsync').mockResolvedValue(undefined);
    vi.spyOn(memory, 'pendingCommitsAsync').mockResolvedValue({
      branch: '',
      head: '',
      commits: [],
    });
    vi.spyOn(memory, 'advanceCommitCursor').mockReturnValue(undefined);
    return host;
  }

  let core = open();

  async function restart() {
    await core.runtime.close();
    core.operationalDatabase.close();
    home = survivor ?? home;
    survivor = undefined;
    core = open();
  }

  async function settle() {
    await core.runtime.whenIdle();
    while (survivor !== undefined) {
      await restart();
      await core.runtime.whenIdle();
    }
  }

  async function arrive(kind: Arrival) {
    const id = `${kind}-${items.length}`;
    const body = `Body of ${id}.`;
    items.push({ id, kind });
    if (kind === 'dm' || kind === 'mention') {
      const channelId = kind === 'dm' ? dm : group;
      await core.channels.appendMessageOnce(OWNER_HUMAN_CONTEXT, channelId, {
        id,
        at: AT,
        author: { kind: 'human' },
        body: kind === 'dm' ? body : `@Ada ${body}`,
        ...(kind === 'dm' ? {} : { mentions: [{ botSlug: BOT, label: 'Ada', start: 0, end: 4 }] }),
      });
      if (kind === 'mention') core.runtime.admitGroupMessage(channelId, id);
      else {
        const admission = core.runtime.admitDmMessage(OWNER_HUMAN_CONTEXT, {
          channelId,
          messageId: id,
          body,
        });
        if (!admission.admitted) throw new Error(admission.reason);
        admission.settled.catch(() => undefined);
      }
      return;
    }
    const payload =
      kind === 'report'
        ? { assignmentReport: { state: 'completed', turn: 1 } }
        : { assignmentLifecycle: { state: 'failed', cause: 'native-turn-error', turn: 1 } };
    const reason = kind === 'report' ? 'assignment-report' : 'assignment-lifecycle';
    attachOperationalModule(core.operationalDatabase, 'turn-outcomes-test').transaction(
      (db) => {
        db.prepare(
          `INSERT INTO source_events (source_event_id, source_kind, bot_slug, assignment_session_id,
             body, created_at, handled_at, attempt_state, expects_reply, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'handled', 0, ?)`,
        ).run(id, reason, BOT, `session-${id}`, body, AT, AT, JSON.stringify(payload));
        db.prepare(
          `INSERT INTO inbox_admissions (source_event_id, bot_slug, reason, source_policy_revision, source_policy_wake_mode)
           VALUES (?, ?, ?, 0, 'immediate')`,
        ).run(id, BOT, reason);
      },
      ['source-event', 'bot-inbox'],
    );
    core.runtime.admitScheduleFiring!(BOT);
  }

  function state(id: string) {
    const row = attachOperationalModule(core.operationalDatabase, 'turn-outcomes-test').read((db) =>
      db
        .prepare(
          `SELECT a.attempt_state FROM inbox_admissions a JOIN source_events e USING (source_event_id)
            WHERE a.bot_slug = ? AND (e.message_id = ? OR e.source_event_id = ?)`,
        )
        .get(BOT, id, id),
    );
    return row?.['attempt_state'] as SourceEventAttemptState | undefined;
  }

  function check(awake: boolean) {
    for (const { id, kind } of items) {
      const shown = turns.filter(({ text }) => text.includes(`Body of ${id}.`));
      const last = shown.at(-1);
      const context = JSON.stringify({ id, state: state(id), shown });
      shown.slice(1).forEach((turn, index) => {
        if (shown.slice(0, index + 1).every(({ sideEffect }) => !sideEffect)) return;
        expect(kind === 'dm' && turn.text.includes(CONTINUED), `repeated ${context}`).toBe(true);
      });
      switch (state(id)) {
        case 'handled':
          expect(last?.end, `handled but not finished ${context}`).toBe('finish');
          break;
        case 'needs-repair':
          expect(last?.end, `repair after a finished turn ${context}`).not.toBe('finish');
          expect(
            shown.some(({ sideEffect }) => sideEffect) ||
              ((kind === 'report' || kind === 'failure') && last?.end === 'host-dies'),
            `repair without a side effect ${context}`,
          ).toBe(true);
          break;
        case 'retryable':
          expect(last !== undefined && last.end !== 'finish', `not tried ${context}`).toBe(true);
          expect(!awake || kind === 'dm', `never retried ${context}`).toBe(true);
          break;
        case 'pending':
        case 'running':
        case undefined:
          expect.fail(`left behind ${context}`);
      }
    }
  }

  try {
    for (const wake of plan) {
      outcomes = [...wake.outcomes];
      let release!: () => void;
      arrived = new Promise((resolve) => (release = resolve));
      for (const kind of wake.arrivals) await arrive(kind);
      release();
      await settle();
      check(false);
    }
    outcomes = [];
    await arrive('mention');
    await settle();
    check(true);
  } finally {
    await core.runtime.close();
    core.operationalDatabase.close();
  }
}

it('no turn outcome loses an Inbox item or repeats one after a side effect', async () => {
  const template = await createTemplate();
  await fc.assert(
    fc.asyncProperty(wakes, (plan) => drive(plan, template)),
    {
      numRuns: Number(process.env.INBOX_TURNS_RUNS ?? 40),
      examples: [
        [[{ arrivals: ['failure'], outcomes: [{ end: 'stop', sideEffect: true }] }]],
        [[{ arrivals: ['report'], outcomes: [{ end: 'fail', sideEffect: true }] }]],
      ],
      interruptAfterTimeLimit: Number(process.env.INBOX_TURNS_LIMIT_MS ?? 60_000),
      markInterruptAsFailure: true,
      ...(process.env.INBOX_TURNS_SEED === undefined
        ? {}
        : { seed: Number(process.env.INBOX_TURNS_SEED) }),
    },
  );
}, 120_000);
