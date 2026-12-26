import { SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { SessionObservation, SessionQueryEngine } from '@deepseek-ai/dsh-session-query';
import { expect, it, vi } from 'vitest';
import { readSessionLog } from '../src/sessions/session-log.js';

it('returns the events of the observation without copying them and releases it', async () => {
  const events: readonly SessionEvent[] = Object.freeze([]);
  const dispose = vi.fn();
  const observation: SessionObservation = {
    source: 'live',
    header: {} as SessionObservation['header'],
    inheritedEventCount: SessionLogOffset(3),
    events,
    cursor: SessionSeq(1),
    retain: () => observation,
    [Symbol.dispose]: dispose,
  };
  const observeSession = vi.fn<SessionQueryEngine['observeSession']>(async () => observation);

  const log = await readSessionLog({ observeSession }, 'session-1');

  expect(log.events).toBe(events);
  expect(log.inheritedEventCount).toBe(3);
  expect(observeSession).toHaveBeenCalledWith('session-1', { projectionMode: 'none' });
  expect(dispose).toHaveBeenCalledOnce();
});
