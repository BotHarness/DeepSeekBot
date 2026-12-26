import { SessionId } from '@deepseek-ai/dsh-session';
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query';

export type SessionLogQuery = Pick<SessionQueryEngine, 'observeSession'>;
export type SessionLog = Pick<SessionObservation, 'events' | 'inheritedEventCount'>;

export async function readSessionLog(
  query: SessionLogQuery,
  sessionId: string,
): Promise<SessionLog> {
  using observation = await query.observeSession(SessionId(sessionId), { projectionMode: 'none' });
  return { events: observation.events, inheritedEventCount: observation.inheritedEventCount };
}
