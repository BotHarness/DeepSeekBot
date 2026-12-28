import { Context } from '@deepseek-ai/cordis';
import {
  buildSessionHeader,
  type SessionLogOffset,
  type SessionEvent,
  type SessionHeader,
  type SessionHeaderMeta,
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

type PrepareOptions = Parameters<StoredSessionStore['prepare']>[1];

interface LegacyPrepareOptions {
  readonly seed?: readonly SessionEvent[];
  readonly meta?: SessionHeader | SessionHeaderMeta;
  readonly inheritedEventCount?: SessionLogOffset;
  readonly eventState?: SessionSeedEventState;
}

export class SessionStore extends StoredSessionStore {
  constructor(ctx: Context) {
    ensureSessionData(ctx);
    super(ctx);
  }

  override prepare(data: ArraySessionData, options: PrepareOptions): StoredSession;
  override prepare(id: SessionId, options?: LegacyPrepareOptions): StoredSession;
  override prepare(
    source: ArraySessionData | SessionId,
    options: PrepareOptions | LegacyPrepareOptions = {},
  ): StoredSession {
    if (typeof source !== 'string') return super.prepare(source, options as PrepareOptions);
    const { seed, meta, inheritedEventCount, eventState } = options as LegacyPrepareOptions;
    const header =
      meta === undefined || 'version' in meta ? meta : buildSessionHeader(source, meta);
    const data = sessionData(
      detached.sessionData,
      source,
      seed,
      header,
      inheritedEventCount,
      eventState ?? 'snapshot',
    );
    return super.prepare(data, { mode: sessionMode(data, seed) });
  }

  create(id: SessionId, options: LegacyPrepareOptions = {}): StoredSession {
    const session = this.prepare(id, options);
    this.enter(session);
    this.announce(session);
    return session;
  }
}
