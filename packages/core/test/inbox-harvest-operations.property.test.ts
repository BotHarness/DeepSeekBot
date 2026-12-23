import fc from 'fast-check';
import { afterAll, expect, it, vi } from 'vitest';
import { attachOperationalModule } from '../src/database/owner.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createCore } from '../src/plugin.js';
import type { OrchestratorAgentRun } from '../src/runtime/bot-runtime.js';
import { createTempRoot } from './helpers.js';

type Session = 'assignment-a' | 'assignment-b';
type Operation =
  | { op: 'report' | 'completion-notice' | 'failure' | 'stop'; session: Session }
  | { op: 'message' };

const AT = '2026-12-05T00:00:00.000Z';
const READINESS_LIMIT = 2_000;

const operation: fc.Arbitrary<Operation> = fc.oneof(
  fc.record({
    op: fc.constantFrom('report', 'completion-notice', 'failure', 'stop'),
    session: fc.constantFrom<Session>('assignment-a', 'assignment-b'),
  }),
  { weight: 1, arbitrary: fc.constant({ op: 'message' } as const) },
);
const arrivals = fc.array(operation, { minLength: 1, maxLength: 7 });
const wakes = fc.array(fc.record({ arrivals, restart: fc.nat(5).map((n) => n === 0) }), {
  minLength: 1,
  maxLength: 4,
});

function openHost(dshHome: string, runs: OrchestratorAgentRun[]) {
  return createCore({
    dshHome,
    agents: {
      async runOrchestrator(run) {
        runs.push(run);
        run.inputAccepted?.();
      },
      async runAssignment() {},
      requestAssignment() {
        throw new Error('No Assignment expected');
      },
      async close() {},
    },
  });
}

const runs: OrchestratorAgentRun[] = [];
let home: string;
let core: ReturnType<typeof createCore> | undefined;
let bots = 0;

function host() {
  if (core !== undefined) return core;
  home = createTempRoot('botharness-inbox-operations-');
  core = openHost(home, runs);
  return core;
}

async function closeHost() {
  const closing = core;
  core = undefined;
  await closing?.runtime.close();
  closing?.operationalDatabase.close();
}

afterAll(closeHost);

async function drive(plan: Array<{ arrivals: Operation[]; restart: boolean }>) {
  const bot = `bot-${++bots}`;
  runs.length = 0;
  host().registry.create({ slug: bot, displayName: bot });
  const dm = host().channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, bot, bot)!.id;
  const unpaired: Array<{ id: string; session: Session }> = [];
  const owed = new Set<string>();
  const latestReport = new Map<Session, string>();
  const latestActionable = new Map<Session, string>();
  let count = 0;

  const insert = (
    kind: 'assignment-report' | 'assignment-lifecycle',
    session: Session,
    payload: object,
    wake: string,
  ) => {
    const id = `${bot}-row-${++count}`;
    attachOperationalModule(host().operationalDatabase, 'inbox-operations-test').transaction(
      (db) => {
        db.prepare(
          `INSERT INTO source_events (source_event_id, source_kind, bot_slug, assignment_session_id,
             body, created_at, handled_at, attempt_state, expects_reply, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'handled', 0, ?)`,
        ).run(id, kind, bot, session, `Body of ${id}.`, AT, AT, JSON.stringify(payload));
        db.prepare(
          `INSERT INTO inbox_admissions (source_event_id, bot_slug, reason, source_policy_revision, source_policy_wake_mode)
           VALUES (?, ?, ?, 0, ?)`,
        ).run(id, bot, kind, wake);
      },
      ['source-event', 'bot-inbox'],
    );
    return id;
  };

  const apply = async (step: Operation) => {
    if (step.op === 'message') {
      const id = `${bot}-message-${++count}`;
      await host().channels.appendMessageOnce(OWNER_HUMAN_CONTEXT, dm, {
        id,
        at: AT,
        author: { kind: 'human' },
        body: `Body of ${id}.`,
      });
      return;
    }
    if (step.op === 'report') {
      const id = insert(
        'assignment-report',
        step.session,
        { assignmentReport: { state: 'completed', turn: 1 } },
        'conditional',
      );
      unpaired.push({ id, session: step.session });
      owed.add(id);
      latestReport.set(step.session, id);
      latestActionable.set(step.session, id);
      return;
    }
    if (step.op === 'completion-notice') {
      const index = unpaired.findIndex(({ session }) => session === step.session);
      if (index < 0) return;
      const [report] = unpaired.splice(index, 1);
      insert(
        'assignment-lifecycle',
        step.session,
        {
          assignmentLifecycle: {
            state: 'completed',
            cause: 'native-turn-completed',
            turn: 1,
            reportSourceEventId: report!.id,
          },
        },
        'immediate',
      );
      return;
    }
    const id = insert(
      'assignment-lifecycle',
      step.session,
      {
        assignmentLifecycle:
          step.op === 'failure'
            ? { state: 'failed', cause: 'native-turn-error', turn: 2 }
            : { state: 'stopped', cause: 'orchestrator-stop' },
      },
      'immediate',
    );
    owed.add(id);
    latestActionable.set(step.session, id);
  };

  try {
    for (const { arrivals: steps, restart } of plan) {
      for (const step of steps) await apply(step);
      if (restart) {
        const sameHome = home;
        await closeHost();
        core = openHost(sameHome, runs);
      }
      const { registry, runtime } = host();
      const get = registry.get.bind(registry);
      let reads = 0;
      const spy = vi
        .spyOn(registry, 'get')
        .mockImplementation((slug) => (++reads > READINESS_LIMIT ? undefined : get(slug)));
      runtime.admitScheduleFiring!(bot);
      await runtime.whenIdle();
      spy.mockRestore();
      expect(reads, 'the Inbox harvest never goes idle').toBeLessThan(READINESS_LIMIT);
      const shown = runs.map((run) => run.inbox ?? '').join('\n');
      expect(
        [...latestReport.values(), ...latestActionable.values()].filter(
          (id) => !shown.includes(`Body of ${id}.`),
        ),
      ).toEqual([]);
      expect(
        attachOperationalModule(host().operationalDatabase, 'inbox-operations-test').read((db) =>
          db
            .prepare(
              `SELECT source_event_id FROM inbox_admissions
                WHERE bot_slug = ? AND attempt_state <> 'handled'
                  AND source_event_id IN (SELECT value FROM json_each(?))`,
            )
            .all(bot, JSON.stringify([...owed])),
        ),
      ).toEqual([]);
    }
  } catch (error) {
    vi.restoreAllMocks();
    await closeHost();
    throw error;
  }
}

it('any order of Assignment and DM arrivals reaches the Bot once woken, and the harvest goes idle', async () => {
  await fc.assert(fc.asyncProperty(wakes, drive), {
    numRuns: Number(process.env.INBOX_OPERATIONS_RUNS ?? 20),
    interruptAfterTimeLimit: Number(process.env.INBOX_OPERATIONS_LIMIT_MS ?? 150_000),
    markInterruptAsFailure: true,
    ...(process.env.INBOX_OPERATIONS_SEED === undefined
      ? {}
      : { seed: Number(process.env.INBOX_OPERATIONS_SEED) }),
  });
}, 240_000);
