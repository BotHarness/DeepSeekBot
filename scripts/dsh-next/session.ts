import { Context } from '@deepseek-ai/cordis';
import {
  SessionLogOffset,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionMessageProjection,
  type SessionSeedEventState,
} from '@deepseek-ai/dsh-session';
import type { ArraySessionData } from '@deepseek-ai/dsh-session-data';
import {
  Session as StoredSession,
  SessionStore as StoredSessionStore,
} from '@deepseek-ai/dsh-session-store';

import { ensureSessionData, sessionData } from './session-data.js';

export * from '@deepseek-ai/dsh-session';

const detached = new Context();
ensureSessionData(detached);
await detached.plugin(StoredSessionStore).await();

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
    ensureSessionData(ctx);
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
