import type { Context } from '@deepseek-ai/cordis';
import {
  checkSessionLog,
  type CheckSessionLogResult,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  SessionLogOffset,
  type SessionSeedEventState,
} from '@deepseek-ai/dsh-session';
import {
  ArraySessionData,
  SessionDataService,
  type SessionDataCreateOptions,
} from '@deepseek-ai/dsh-session-data';

export function sessionData(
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

class MemorySessionData extends SessionDataService {
  readonly stored = new Map<string, CheckSessionLogResult>();

  protected createData(header: SessionHeader, options: SessionDataCreateOptions) {
    const log = checkSessionLog(
      header.id,
      header,
      options.seed,
      options.inheritedEventCount,
      'snapshot',
    );
    this.stored.set(header.id, log);
    return Promise.resolve(new ArraySessionData(log, this));
  }

  open(id: SessionId) {
    const log = this.stored.get(id);
    return log === undefined
      ? Promise.reject(new Error(`Session ${id} is not stored`))
      : Promise.resolve(
          new ArraySessionData(
            { ...log, inheritedEventCount: log.inheritedEventCount ?? SessionLogOffset(0) },
            this,
          ),
        );
  }
}

export function ensureSessionData(ctx: Context): void {
  if (ctx.get('sessionData') === undefined) new MemorySessionData(ctx);
}
