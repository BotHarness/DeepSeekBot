import { Context } from '@deepseek-ai/cordis';
import {
  checkSessionLog,
  SessionLogOffset,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionMessageProjection,
  type SessionSeedEventState,
} from '@deepseek-ai/dsh-session';
import {
  ArraySessionData,
  SessionDataService,
  type SessionDataCreateOptions,
} from '@deepseek-ai/dsh-session-data';
import {
  Session as StoredSession,
  SessionStore as StoredSessionStore,
} from '@deepseek-ai/dsh-session-store';

export * from '@deepseek-ai/dsh-session';

class MemorySessionData extends SessionDataService {
  protected createData(header: SessionHeader, options: SessionDataCreateOptions) {
    return Promise.resolve(
      sessionData(this, header.id, options.seed, header, options.inheritedEventCount, 'snapshot'),
    );
  }

  open(id: SessionId): Promise<never> {
    return Promise.reject(new Error(`Session ${id} is not stored`));
  }
}

const detached = new Context();
await detached.plugin(MemorySessionData).await();
await detached.plugin(StoredSessionStore).await();

function sessionData(
  service: SessionDataService,
  id: SessionId,
  seed: readonly SessionEvent[] | undefined,
  header: SessionHeader | undefined,
  inheritedEventCount: SessionLogOffset | undefined,
  state: SessionSeedEventState | 'snapshot',
): ArraySessionData {
  return new ArraySessionData(
    checkSessionLog(id, header, seed, inheritedEventCount, state),
    service,
  );
}

function sessionMode(
  data: ArraySessionData,
  seed: readonly SessionEvent[] | undefined,
): 'create' | 'restore' {
  return seed === undefined || data.header.isSeeded ? 'create' : 'restore';
}

export type Session = StoredSession;
export const Session = {
  [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof StoredSession;
  },
  create(
    id: SessionId,
    seed?: readonly SessionEvent[],
    header?: SessionHeader,
    inheritedEventCount?: SessionLogOffset,
    projections: readonly SessionMessageProjection[] = [],
  ): StoredSession {
    const data = sessionData(
      detached.sessionData,
      id,
      seed,
      header,
      inheritedEventCount,
      'snapshot',
    );
    return StoredSession.fromData(data, { mode: sessionMode(data, seed), projections });
  },
  fromRestore(
    id: SessionId,
    seed: readonly SessionEvent[],
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
    eventState: SessionSeedEventState,
    projections: readonly SessionMessageProjection[] = [],
  ): StoredSession {
    return StoredSession.fromData(
      sessionData(detached.sessionData, id, seed, header, inheritedEventCount, eventState),
      { mode: 'restore', projections },
    );
  },
};

export class SessionStore extends StoredSessionStore {
  constructor(ctx: Context) {
    if (ctx.get('sessionData') === undefined) new MemorySessionData(ctx);
    super(ctx);
  }

  create(
    id: SessionId,
    options: {
      seed?: readonly SessionEvent[];
      meta?: SessionHeader;
      inheritedEventCount?: SessionLogOffset;
    } = {},
  ): StoredSession {
    const data = sessionData(
      detached.sessionData,
      id,
      options.seed,
      options.meta,
      options.inheritedEventCount,
      'snapshot',
    );
    const session = this.prepare(data, { mode: sessionMode(data, options.seed) });
    this.enter(session);
    this.announce(session);
    return session;
  }
}
