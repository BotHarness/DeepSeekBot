import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-session-persistence';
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

  async open(id: SessionId) {
    const log = this.stored.get(id) ?? (await this.openPersisted(id));
    if (log === undefined) throw new Error(`Session ${id} is not stored`);
    return new ArraySessionData(
      { ...log, inheritedEventCount: log.inheritedEventCount ?? SessionLogOffset(0) },
      this,
    );
  }

  private async openPersisted(id: SessionId): Promise<CheckSessionLogResult | undefined> {
    const persistence = this.ctx.get('sessionPersistence');
    if (persistence === undefined) return undefined;
    const reader = await persistence.open(id, 'read');
    try {
      const { events, eventState } = await reader.read(SessionLogOffset(0));
      return checkSessionLog(id, reader.header, events, reader.inheritedEventCount, eventState);
    } finally {
      await reader.close();
    }
  }
}

export function ensureSessionData(ctx: Context): void {
  if (ctx.get('sessionData') === undefined) new MemorySessionData(ctx);
}
