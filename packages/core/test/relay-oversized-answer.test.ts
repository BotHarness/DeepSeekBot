import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHostRequests } from '@botharness/host-client/client-requests';
import { MethodRefused } from '@botharness/host-client/client-errors';
import { relayPhoneFixture } from './relay-load-fixture.js';

const mapping = vi.hoisted((): { relay: string } => ({ relay: '' }));
vi.mock('ws', async (original) => {
  const actual = await original<typeof import('ws')>();
  return {
    ...actual,
    WebSocket: class extends actual.WebSocket {
      constructor(url: string | URL, options?: import('ws').ClientOptions) {
        super(String(url).replace('wss://relay.example.com', mapping.relay), options);
      }
    },
  };
});

const MiB = 1024 * 1024;
const PHONE_DEADLINE_MS = 10_000;
let fixture: Awaited<ReturnType<typeof relayPhoneFixture>>;

beforeEach(async () => {
  const realFetch = globalThis.fetch;
  fixture = await relayPhoneFixture({
    ...(process.env.BOTHARNESS_TEST_GO_RELAY
      ? { binary: process.env.BOTHARNESS_TEST_GO_RELAY }
      : {}),
    phoneLink: { bytesPerSecond: 300_000, latencyMs: 60 },
    mapRelay: (url) => (mapping.relay = url),
    stubFetch: (map) =>
      vi.stubGlobal('fetch', (url: string, init: RequestInit) => realFetch(map(url), init)),
    handler: (request, body, response) => {
      const call = JSON.parse(body) as { rpcId: string };
      const size = /\/answer(\d+)$/u.exec(request.url ?? '')?.[1];
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          type: 'server-response',
          rpcId: call.rpcId,
          result: { ok: true, value: size ? { text: 'x'.repeat(Number(size)) } : { pong: true } },
        }),
      );
    },
  });
}, 30_000);

afterEach(async () => {
  await fixture.close();
  vi.unstubAllGlobals();
});

let pairingSockets = 0;

function phone() {
  pairingSockets = fixture.channelsOpened();
  const carrier = fixture.dial();
  return createHostRequests(
    { routes: [fixture.origin], credential: 'test', carrier },
    carrier,
    {},
    { 'content-type': 'application/json' },
    PHONE_DEADLINE_MS,
    { route: fixture.origin },
  );
}

async function refusal(call: Promise<unknown>) {
  const error = await call.then(
    () => undefined,
    (cause: unknown) => cause,
  );
  return error instanceof MethodRefused
    ? { code: error.code, details: error.details }
    : { failed: error instanceof Error ? error.message : String(error) };
}

it('refuses a 2–4 MiB answer as too large without closing the phone channel', async () => {
  const host = phone();
  expect(await refusal(host.call(`answer${3 * MiB}`))).toMatchObject({
    code: 'response-too-large',
    details: { route: 'relay' },
  });
  await expect(host.call('ping')).resolves.toEqual({ pong: true });
  expect(fixture.channelsOpened() - pairingSockets).toBe(1);
}, 40_000);

it('refuses an answer above 4 MiB as too large without closing the phone channel', async () => {
  const host = phone();
  expect(await refusal(host.call(`answer${5 * MiB}`))).toMatchObject({
    code: 'response-too-large',
  });
  await expect(host.call('ping')).resolves.toEqual({ pong: true });
  expect(fixture.channelsOpened() - pairingSockets).toBe(1);
}, 40_000);

it('answers a concurrent small request on the same channel while a large one is refused', async () => {
  const host = phone();
  const [big, huge, small] = await Promise.all([
    refusal(host.call(`answer${3 * MiB}`)),
    refusal(host.call(`answer${5 * MiB}`)),
    host.call('ping'),
  ]);
  expect(big).toMatchObject({ code: 'response-too-large' });
  expect(huge).toMatchObject({ code: 'response-too-large' });
  expect(small).toEqual({ pong: true });
  await expect(host.call('ping')).resolves.toEqual({ pong: true });
  expect(fixture.channelsOpened() - pairingSockets).toBe(1);
}, 40_000);

it('still delivers an answer that fits the relay over a slow phone link', async () => {
  const host = phone();
  const answer = (await host.call(`answer${400 * 1024}`)) as { text: string };
  expect(answer.text).toHaveLength(400 * 1024);
  expect(fixture.channelsOpened() - pairingSockets).toBe(1);
}, 40_000);
