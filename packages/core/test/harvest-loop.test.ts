import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachOperationalModule } from '../src/database/owner.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createCore } from '../src/plugin.js';
import type { OrchestratorAgentRun } from '../src/runtime/bot-runtime.js';
import { createOrchestratorScheduling } from '../src/runtime/orchestrator-scheduling.js';
import { createTempRoot } from './helpers.js';

interface InboxRow {
  id: string;
  kind: 'assignment-report' | 'assignment-lifecycle';
  session: string;
  pairedReport?: string;
}

const report = (id: string, session = 'assignment-1'): InboxRow => ({
  id,
  kind: 'assignment-report',
  session,
});
const pairedNotice = (id: string, pairedReport: string, session = 'assignment-1'): InboxRow => ({
  id,
  kind: 'assignment-lifecycle',
  session,
  pairedReport,
});
const failureNotice = (id: string, session = 'assignment-1'): InboxRow => ({
  id,
  kind: 'assignment-lifecycle',
  session,
});

const READINESS_LIMIT = 2_000;

async function harvest(rows: InboxRow[]) {
  const runs: OrchestratorAgentRun[] = [];
  const core = createCore({
    dshHome: createTempRoot('botharness-harvest-loop-'),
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
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, 'ada', 'Ada');
  const database = attachOperationalModule(core.operationalDatabase, 'harvest-loop-test');
  database.transaction(
    (db) => {
      for (const row of rows) {
        db.prepare(
          `INSERT INTO source_events (source_event_id, source_kind, bot_slug, assignment_session_id,
             body, created_at, handled_at, attempt_state, expects_reply, payload_json)
           VALUES (?, ?, 'ada', ?, ?, ?, ?, 'handled', 0, ?)`,
        ).run(
          row.id,
          row.kind,
          row.session,
          `Body of ${row.id}`,
          '2026-12-05T00:00:00.000Z',
          '2026-12-05T00:00:00.000Z',
          JSON.stringify(
            row.kind === 'assignment-report'
              ? { assignmentReport: { state: 'completed', turn: 1 } }
              : row.pairedReport === undefined
                ? { assignmentLifecycle: { state: 'failed', cause: 'native-turn-error', turn: 2 } }
                : {
                    assignmentLifecycle: {
                      state: 'completed',
                      cause: 'native-turn-completed',
                      turn: 1,
                      reportSourceEventId: row.pairedReport,
                    },
                  },
          ),
        );
        db.prepare(
          `INSERT INTO inbox_admissions (source_event_id, bot_slug, reason, source_policy_revision, source_policy_wake_mode)
           VALUES (?, 'ada', ?, 0, ?)`,
        ).run(row.id, row.kind, row.kind === 'assignment-report' ? 'conditional' : 'immediate');
      }
    },
    ['source-event', 'bot-inbox'],
  );
  const get = core.registry.get.bind(core.registry);
  let reads = 0;
  const spy = vi
    .spyOn(core.registry, 'get')
    .mockImplementation((slug) => (++reads > READINESS_LIMIT ? undefined : get(slug)));
  try {
    core.runtime.admitScheduleFiring!('ada');
    await core.runtime.whenIdle();
    const states = database.read((db) =>
      db
        .prepare(
          `SELECT a.source_event_id AS id, a.attempt_state AS state FROM inbox_admissions a
            WHERE a.bot_slug = 'ada' ORDER BY a.rowid`,
        )
        .all(),
    ) as unknown as Array<{ id: string; state: string }>;
    return { reads, runs, states };
  } finally {
    spy.mockRestore();
    await core.runtime.close();
    core.operationalDatabase.close();
  }
}

describe('Inbox harvest of paired Assignment notices', () => {
  it.each([
    {
      order: 'a report, its completion notice, then a later failure notice',
      rows: [report('r1'), pairedNotice('l1', 'r1'), failureNotice('l2')],
    },
    {
      order: 'a completion notice followed by a failure notice',
      rows: [pairedNotice('l1', 'r1'), failureNotice('l2')],
    },
    {
      order: 'a failure notice followed by a completion notice',
      rows: [failureNotice('l2'), pairedNotice('l1', 'r1')],
    },
  ])('shows the Bot $order in one turn and stops', async ({ rows }) => {
    const { reads, runs, states } = await harvest(rows);
    expect(reads).toBeLessThan(READINESS_LIMIT);
    expect(runs).toHaveLength(1);
    const shown = runs[0]!.inbox;
    for (const row of rows) expect(shown).toContain(`Body of ${row.id}`);
    expect(states).toEqual(rows.map((row) => ({ id: row.id, state: 'handled' })));
  });

  it('reaches reports older than a full window of completion notices', async () => {
    const sessions = Array.from({ length: 21 }, (_, index) => index);
    const { reads, runs, states } = await harvest([
      ...sessions.map((index) => report(`r${index}`, `assignment-${index}`)),
      ...sessions.map((index) => pairedNotice(`l${index}`, `r${index}`, `assignment-${index}`)),
    ]);
    expect(reads).toBeLessThan(READINESS_LIMIT);
    expect(states).toHaveLength(42);
    expect(states.filter((row) => row.state !== 'handled')).toEqual([]);
    const shown = runs.map((run) => run.inbox).join('\n');
    for (const index of sessions) expect(shown).toMatch(new RegExp(`Body of r${index}\\b`, 'u'));
  });
});

describe('harvest recheck', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function schedulingFixture(runHarvestTurn: () => Promise<boolean>) {
    let waiting = true;
    let unreadable = false;
    let turns = 0;
    const warnings: string[] = [];
    const scheduling = createOrchestratorScheduling({
      activeTurns: new Map(),
      activityEvents: { armSnooze: () => undefined } as never,
      checkHarvestReadiness: (slug) => {
        if (unreadable) throw new Error('database is locked');
        if (waiting) scheduling.scheduleHarvest(slug);
      },
      closed: () => false,
      database: {} as never,
      held: new Map(),
      inboxFactoryRetries: new Map(),
      pendingHarvests: new Set(),
      recoverPendingDigests: () => undefined,
      registry: { get: () => ({ slug: 'ada' }) } as never,
      runHarvestTurn: () =>
        ++turns > 1_000 ? new Promise<boolean>(() => undefined) : runHarvestTurn(),
      tails: new Map(),
      warn: (message) => warnings.push(message),
    });
    return {
      scheduling,
      warnings,
      setUnreadable: (value: boolean) => {
        unreadable = value;
      },
      settle: () => {
        waiting = false;
      },
    };
  }

  it.each(['claims nothing', 'throws'])(
    'backs off and warns once while a harvest %s',
    async (outcome) => {
      let harvests = 0;
      const { scheduling, warnings } = schedulingFixture(async () => {
        harvests += 1;
        if (outcome === 'throws') throw new Error('database is locked');
        return false;
      });
      scheduling.scheduleHarvest('ada');
      await vi.advanceTimersByTimeAsync(0);
      expect(harvests).toBe(2);
      await vi.advanceTimersByTimeAsync(250);
      expect(harvests).toBe(3);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(harvests).toBeLessThan(25);
      expect(harvests).toBeGreaterThan(10);
      expect(warnings.map((line) => JSON.parse(line))).toEqual([
        {
          component: 'bot-runtime',
          event: 'inbox-harvest-stalled',
          botSlug: 'ada',
          delayMs: 250,
        },
      ]);
      scheduling.clearHarvestTimers();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('keeps backing off when the readiness check itself fails in the timer', async () => {
    let harvests = 0;
    const fixture = schedulingFixture(async () => {
      harvests += 1;
      return false;
    });
    fixture.scheduling.scheduleHarvest('ada');
    await vi.advanceTimersByTimeAsync(0);
    fixture.setUnreadable(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harvests).toBe(2);
    expect(vi.getTimerCount()).toBe(1);
    fixture.setUnreadable(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(harvests).toBeGreaterThan(2);
    fixture.scheduling.clearHarvestTimers();
  });

  it.each([true, false])(
    'retries when the check right after a harvest fails (progress: %s)',
    async (progressed) => {
      let harvests = 0;
      const fixture = schedulingFixture(async () => {
        harvests += 1;
        return progressed;
      });
      fixture.setUnreadable(true);
      fixture.scheduling.scheduleHarvest('ada');
      await vi.advanceTimersByTimeAsync(0);
      expect(harvests).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      fixture.setUnreadable(false);
      if (progressed) fixture.settle();
      await vi.advanceTimersByTimeAsync(250);
      expect(harvests).toBe(progressed ? 1 : 2);
      fixture.scheduling.clearHarvestTimers();
    },
  );

  it('serves an arrival during a stalled harvest without waiting for the backoff', async () => {
    let harvests = 0;
    const fixture = schedulingFixture(async () => {
      harvests += 1;
      if (harvests === 3) fixture.scheduling.scheduleHarvest('ada');
      return false;
    });
    fixture.scheduling.scheduleHarvest('ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(harvests).toBe(2);
    fixture.scheduling.scheduleHarvest('ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(harvests).toBe(4);
    fixture.scheduling.clearHarvestTimers();
  });

  it('rechecks at once after a harvest that made progress, even after a stall', async () => {
    let harvests = 0;
    const progress = [false, false, true, true, true];
    const fixture = schedulingFixture(async () => {
      const progressed = progress[harvests] ?? true;
      harvests += 1;
      if (harvests === progress.length) fixture.settle();
      return progressed;
    });
    fixture.scheduling.scheduleHarvest('ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(harvests).toBe(2);
    fixture.scheduling.scheduleHarvest('ada');
    await vi.advanceTimersByTimeAsync(0);
    expect(harvests).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });
});
