import { expect, it } from 'vitest';
import type { HostCarrier } from '@botharness/host-protocol/carrier';
import { answerTooLarge, createHostRequests } from '../src/client-requests';
import { createHostResources } from '../src/client-resources';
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

it('keeps the too-large code when the refusal body cannot be read', async () => {
  const carrier: HostCarrier = {
    request: async () => ({
      status: 413,
      text: () => Promise.reject(new Error('body lost')),
    }),
    openSocket: () => {
      throw new Error('no socket expected');
    },
  };
  const connection = { route: 'http://127.0.0.1:1', running: true };
  const options = { routes: [connection.route], credential: 'test', carrier };
  const { host } = createHostRequests(options, carrier, {}, {}, 1000, connection);
  await expect(host.call('ping', {})).rejects.toMatchObject({ code: 'response-too-large' });
  const remote = { ...connection, route: 'https://host.example.com' };
  const { resource } = createHostResources(options, carrier, {}, 1000, remote, () => {});
  await expect(resource('/file').read!(new AbortController().signal)).rejects.toMatchObject({
    code: 'response-too-large',
  });
});
