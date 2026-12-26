import fc from 'fast-check';
import { expect, it } from 'vitest';
import { orchestratorPermissionHost, type Notice } from './support/orchestrator-permission.js';

const BOTS = { 'ada-1': 'ada', 'ada-2': 'ada', 'bea-1': 'bea' };
const SESSIONS = ['ada-1', 'ada-2', 'bea-1'] as const;

const operation = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({
      op: fc.constantFrom('change-mode', 'change-approval', 'admit'),
      session: fc.constantFrom(...SESSIONS),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ op: 'flip-setting' } as const) },
  {
    weight: 2,
    arbitrary: fc.record({ op: fc.constant('settle' as const), saved: fc.boolean() }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ op: fc.constant('dm-fails' as const), fails: fc.boolean() }),
  },
  { weight: 1, arbitrary: fc.constant({ op: 'restart' } as const) },
);

type Operation = typeof operation extends fc.Arbitrary<infer T> ? T : never;

async function drive(operations: Operation[]) {
  const host = await orchestratorPermissionHost(BOTS);
  const left = new Map<string, object>();
  const told = new Set<string>();
  const owed = new Set<string>();
  let dmFails = false;
  const waiting: Notice[] = [];
  let logged = 0;
  try {
    for (const step of operations) {
      if (step.op === 'change-mode') host.changeMode(step.session);
      else if (step.op === 'change-approval') host.changeApproval(step.session);
      else if (step.op === 'flip-setting') host.flipSetting();
      else if (step.op === 'settle') {
        const notice = waiting.shift();
        await notice?.settle(step.saved);
        if (notice !== undefined && !step.saved) {
          told.delete(notice.sessionId);
          owed.add(notice.sessionId);
        }
      } else if (step.op === 'dm-fails') {
        dmFails = step.fails;
        host.failDms(dmFails);
      } else if (step.op === 'restart') {
        for (const notice of waiting.splice(0)) await notice.settle(true);
        await host.restart();
        left.clear();
        told.clear();
        owed.clear();
      } else {
        const id = step.session;
        const before = JSON.stringify(host.permission(id));
        const setting = JSON.stringify(host.setting());
        const sent = host.notices.length;
        const last = JSON.stringify(left.get(id));
        const changedByOthers = last === setting && before !== last;
        if (changedByOthers) logged++;
        expect(await host.admit(id)).toBeUndefined();
        expect(host.permission(id)).toEqual(host.setting());
        left.set(id, host.setting());
        if (changedByOthers && !told.has(id)) owed.add(id);
        const notices = host.notices.slice(sent);
        const sends = owed.has(id) && !dmFails;
        expect(notices.map(({ sessionId, channelId }) => [sessionId, channelId])).toEqual(
          sends ? [[id, `dm-${BOTS[id]}`]] : [],
        );
        if (sends) {
          owed.delete(id);
          told.add(id);
        }
        waiting.push(...notices);
      }
      expect(host.warnings).toHaveLength(logged);
    }
  } finally {
    await host.close();
  }
}

it('any order of changes, admissions, failed saves and restarts keeps the setting and tells each change once', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 40, size: 'max' }), drive),
    {
      numRuns: Number(process.env.PERMISSION_OPERATIONS_RUNS ?? 200),
      ...(process.env.PERMISSION_OPERATIONS_SEED === undefined
        ? {}
        : { seed: Number(process.env.PERMISSION_OPERATIONS_SEED) }),
    },
  );
}, 60_000);
