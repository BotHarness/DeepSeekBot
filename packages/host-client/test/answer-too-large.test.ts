import { expect, it } from 'vitest';
import { answerTooLarge } from '../src/client-requests';
import { MethodRefused } from '../src/client-errors';

it('names the relay limit when the gateway refuses an answer over the relay', () => {
  const error = answerTooLarge(
    'botharness/memorySnapshot',
    JSON.stringify({ code: 'response-too-large', limit: 600 * 1024, route: 'relay' }),
  );
  expect(error).toBeInstanceOf(MethodRefused);
  expect(error.code).toBe('response-too-large');
  expect(error.details).toEqual({ limit: 600 * 1024, route: 'relay' });
  expect(error.message).toBe(
    'The answer to botharness/memorySnapshot is too large for this connection (limit 600 KiB over the relay). Other requests still work.',
  );
});

it('keeps the too-large code when an older Host sends no refusal body', () => {
  const error = answerTooLarge('botharness/ping', '');
  expect(error.code).toBe('response-too-large');
  expect(error.details).toEqual({});
  expect(error.message).toBe(
    'The answer to botharness/ping is too large for this connection. Other requests still work.',
  );
});
