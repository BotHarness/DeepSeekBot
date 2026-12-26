import { Context } from '@deepseek-ai/cordis';
import {
  SessionId,
  SessionLogOffset,
  SessionStore,
  type Session,
  type SessionEvent,
  type SessionHeader,
} from '@deepseek-ai/dsh-session';
import {
  SessionPersistence,
  SessionPersistenceRevision,
} from '@deepseek-ai/dsh-session-persistence';
import { SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { readSessionLog, type SessionLog } from '../src/sessions/session-log.js';

const SESSIONS = ['ada', 'bea', 'cho'] as const;
const CAPACITY = 1;

const operation = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      op: fc.constantFrom('toggle', 'append', 'save', 'read'),
      session: fc.constantFrom(...SESSIONS),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({ op: fc.constant('answer' as const), waiting: fc.nat(5) }),
  },
);
type Operation = typeof operation extends fc.Arbitrary<infer T> ? T : never;

class SlowPersistence extends SessionPersistence {
  readonly headers = new Map<string, SessionHeader>();
  readonly logs = new Map<string, readonly SessionEvent[]>();
  readonly waiting: Array<() => void> = [];

  private answer(): Promise<void> {
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  override create(): never {
    throw new Error('not used');
  }

  override async open(id: SessionId) {
    await this.answer();
    return {
      id,
      header: this.headers.get(id)!,
      inheritedEventCount: SessionLogOffset(0),
      access: 'read' as const,
      read: async () => {
        await this.answer();
        const events = structuredClone(this.logs.get(id)!);
        await this.answer();
        return { eventState: 'detached' as const, events };
      },
      append: () => Promise.reject(new Error('read only')),
      flush: () => Promise.reject(new Error('read only')),
      close: async () => {},
      [Symbol.asyncDispose]: async () => {},
    };
  }

  override async flush() {}

  override async stat(id: SessionId) {
    await this.answer();
    return {
      header: this.headers.get(id)!,
      revision: SessionPersistenceRevision(String(this.logs.get(id)!.length)),
    };
  }

  override async list() {
    return [];
  }
}

class LogQuery extends SessionQueryEngine {
  override searchSessions(): never {
    throw new Error('not used');
  }

  override searchEvents(): never {
    throw new Error('not used');
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function drive(operations: Operation[]) {
  const ctx = new Context();
  const store = new SessionStore(ctx);
  const saved = new SlowPersistence(ctx);
  const query = new LogQuery(ctx, { preparedSessionCacheSize: CAPACITY });
  const written = new Map<string, string[]>();
  const live = new Map<string, { session: Session; detach: () => void }>();
  const reads: Array<Promise<void>> = [];
  const finished: Array<{ log: SessionLog; text: string }> = [];
  let count = 0;

  const open = (id: string, seed?: readonly SessionEvent[]) => {
    const session = store.prepare(
      SessionId(id),
      seed === undefined
        ? undefined
        : {
            seed: structuredClone([...seed]),
            meta: saved.headers.get(id)!,
            inheritedEventCount: SessionLogOffset(0),
            eventState: 'detached',
          },
    );
    live.set(id, { session, detach: store.enter(session) });
    store.announce(session);
    return session;
  };
  const append = (id: string) => {
    const title = `${id} ${++count}`;
    live.get(id)!.session.append('session/title', { title, source: 'user' } as never);
    written.get(id)!.push(title);
  };
  const save = (id: string) => saved.logs.set(id, live.get(id)!.session.snapshotEvents());
  const titles = (log: SessionLog) =>
    log.events.flatMap((event) =>
      event.type === 'session/title' ? [(event.data as { title: string }).title] : [],
    );
  const read = async (id: string) => {
    const began = written.get(id)!.length;
    const log = await readSessionLog(query, id);
    const seen = titles(log);
    expect(seen.length, 'a read lost events that were there when it began').toBeGreaterThanOrEqual(
      began,
    );
    expect(seen).toEqual(written.get(id)!.slice(0, seen.length));
    finished.push({ log, text: JSON.stringify(log) });
  };
  const answerAll = async () => {
    await settle();
    while (saved.waiting.length > 0) {
      saved.waiting.shift()!();
      await settle();
    }
  };

  try {
    for (const id of SESSIONS) {
      written.set(id, []);
      saved.headers.set(id, open(id).header);
      append(id);
      save(id);
    }
    for (const step of operations) {
      if (step.op === 'answer') {
        saved.waiting.splice(step.waiting % Math.max(1, saved.waiting.length), 1)[0]?.();
        await settle();
      } else if (step.op === 'read') {
        const reading = read(step.session);
        reading.catch(() => undefined);
        reads.push(reading);
      } else if (step.op === 'toggle') {
        const current = live.get(step.session);
        if (current === undefined) open(step.session, saved.logs.get(step.session)!);
        else {
          save(step.session);
          live.delete(step.session);
          current.detach();
        }
      } else if (live.has(step.session)) {
        if (step.op === 'append') append(step.session);
        else save(step.session);
      }
    }
    await answerAll();
    await Promise.all(reads);
    for (const { log, text } of finished)
      expect(JSON.stringify(log), 'a finished read changed afterwards').toBe(text);
    for (const [id] of live) {
      const [first, second] = [await readSessionLog(query, id), await readSessionLog(query, id)];
      expect(
        first.events.every((event, index) => event === second.events[index]),
        'reading an open Session copied its events',
      ).toBe(true);
    }
    const { cache } = (
      query as unknown as { _observations: { cache: Map<string, { refs: number }> } }
    )._observations;
    expect([...cache.values()].filter(({ refs }) => refs !== 0)).toEqual([]);
    expect(cache.size, 'logs of closed Sessions stay in memory').toBeLessThanOrEqual(CAPACITY);
  } finally {
    await answerAll();
    await Promise.allSettled(reads);
    await ctx.fiber.dispose();
  }
}

it('any order of opens, appends, saves and slow reads returns a current log and holds nothing', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(operation, { minLength: 1, maxLength: 60, size: 'max' }), drive),
    {
      numRuns: Number(process.env.SESSION_LOG_OPERATIONS_RUNS ?? 200),
      ...(process.env.SESSION_LOG_OPERATIONS_SEED === undefined
        ? {}
        : { seed: Number(process.env.SESSION_LOG_OPERATIONS_SEED) }),
    },
  );
}, 120_000);
