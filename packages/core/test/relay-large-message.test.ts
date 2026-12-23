import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  readChannelChanges,
  readChannelJournal,
  readChannelTimeline,
  wireMessage,
} from '@botharness/host-client/channel-messages';
import { createHostRequests } from '@botharness/host-client/client-requests';

import type { ChannelChangeCursor } from '../src/channels/timeline.js';
import {
  answerLimit,
  BODY_LIMIT,
  RELAY_ANSWER_LIMIT,
} from '../src/devices/encrypted-gateway-answer.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { heavyChannel } from './channel-sync-fixtures.js';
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

const KiB = 1024;
const COUNT = 8;
const LARGE = new Map([
  [2, 700 * KiB],
  [5, 3 * 1024 * KiB],
]);
const ids = Array.from({ length: COUNT }, (_, i) => `m-${String(i).padStart(6, '0')}`);
const bodySizes = ids.map((_, i) => LARGE.get(i) ?? 200);

let scene: Awaited<ReturnType<typeof heavyChannel>>;
let fixture: Awaited<ReturnType<typeof relayPhoneFixture>>;
let answers: { method: string; bytes: number }[];

beforeEach(async () => {
  answers = [];
  scene = await heavyChannel('dm-mixed', 0);
  for (const [index, chars] of bodySizes.entries())
    await scene.append(index, { human: true, chars, lang: 'en' });
  const realFetch = globalThis.fetch;
  fixture = await relayPhoneFixture({
    ...(process.env.BOTHARNESS_TEST_GO_RELAY
      ? { binary: process.env.BOTHARNESS_TEST_GO_RELAY }
      : {}),
    phoneLink: { bytesPerSecond: 25_000_000, latencyMs: 2 },
    hostUplink: { bytesPerSecond: 5_000_000, latencyMs: 2 },
    mapRelay: (url) => (mapping.relay = url),
    stubFetch: (map) =>
      vi.stubGlobal('fetch', (url: string, init: RequestInit) => realFetch(map(url), init)),
    handler: (request, body, response) => {
      const call = JSON.parse(body) as { rpcId: string; payload: { args: never } };
      const method = request.url!.split('/').at(-1)!;
      const { channels, channelId } = scene;
      const { args } = call.payload;
      const value =
        method === 'channelChanges'
          ? channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, args)
          : method === 'channelJournalPage'
            ? channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, args)
            : method === 'channelTimeline'
              ? {
                  page: channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, args),
                  revision: channels.revision(channelId),
                }
              : method === 'ping'
                ? { pong: true }
                : { text: 'x'.repeat(700 * KiB) };
      const text = JSON.stringify({
        type: 'server-response',
        rpcId: call.rpcId,
        result: { ok: true, value },
      });
      answers.push({ method, bytes: Buffer.byteLength(text) });
      response.setHeader('content-type', 'application/json');
      response.end(text);
    },
  });
}, 30_000);

afterEach(async () => {
  await fixture.close();
  vi.unstubAllGlobals();
});

function phone() {
  const paired = fixture.channelsOpened();
  const carrier = fixture.dial();
  const { host } = createHostRequests(
    { routes: [fixture.origin], credential: 'test', carrier },
    carrier,
    {},
    { 'content-type': 'application/json' },
    10_000,
    { route: fixture.origin },
  );
  return { host, channels: () => fixture.channelsOpened() - paired };
}

const largeAnswers = (method: string) =>
  answers.filter((answer) => answer.method === method && answer.bytes > RELAY_ANSWER_LIMIT).length;

it('catches up past a 700 KiB and a 3 MiB message with channelChanges', async () => {
  const { host, channels } = phone();
  const held = new Map<string, number>();
  let cursor: ChannelChangeCursor = scene.start;
  for (;;) {
    const page = await readChannelChanges(host, scene.channelId, cursor, wireMessage);
    if (page.reset) throw new Error('unexpected reset');
    for (const { message } of page.upserts) held.set(message.id, message.body.length);
    cursor = page.cursor;
    if (!page.hasMore) break;
  }
  expect([...held]).toEqual(ids.map((id, index) => [id, bodySizes[index]]));
  expect(largeAnswers('channelChanges')).toBe(2);
  expect(channels()).toBe(1);
}, 60_000);

it('pages history past both large messages with channelJournalPage', async () => {
  const { host, channels } = phone();
  const through = scene.channels.revision(scene.channelId)!;
  const held: [string, number][] = [];
  let before: number | undefined;
  for (;;) {
    const page = await readChannelJournal(
      host,
      scene.channelId,
      { through, limit: 50, ...(before === undefined ? {} : { before }) },
      wireMessage,
    );
    held.unshift(
      ...page.entries.map(({ message }): [string, number] => [message.id, message.body.length]),
    );
    if (!page.hasOlder) break;
    before = page.entries[0]!.revision;
  }
  expect(held).toEqual(ids.map((id, index) => [id, bodySizes[index]]));
  expect(largeAnswers('channelJournalPage')).toBe(2);
  expect(channels()).toBe(1);
}, 60_000);

it('pages newer past both large messages with channelTimeline', async () => {
  const { host, channels } = phone();
  const read = async (request: Parameters<typeof readChannelTimeline>[2]) =>
    (await readChannelTimeline(host, scene.channelId, request, wireMessage)).page;
  let page = await read({ direction: 'around', around: ids[0]!, olderLimit: 0, newerLimit: 0 });
  const held = page.entries.map((message) => [message.id, message.body.length]);
  while (page.hasNewer) {
    page = await read({ direction: 'newer', cursor: page.newerCursor!, limit: 50 });
    held.push(...page.entries.map((message) => [message.id, message.body.length]));
  }
  expect(held).toEqual(ids.map((id, index) => [id, bodySizes[index]]));
  expect(largeAnswers('channelTimeline')).toBe(2);
  expect(channels()).toBe(1);
}, 60_000);

it('still refuses the same size from another method and keeps the channel open', async () => {
  const { host, channels } = phone();
  for (const method of ['memorySnapshot', 'channelChangesExport', 'channelTimeline/export'])
    await expect(host.call(method, {})).rejects.toMatchObject({
      code: 'response-too-large',
      details: { limit: RELAY_ANSWER_LIMIT, route: 'relay' },
    });
  await expect(host.call('ping', {})).resolves.toEqual({ pong: true });
  expect(channels()).toBe(1);
}, 60_000);

it('exempts only the exact chat sync paths, and only from the relay limit', () => {
  const api = '/botharness-device/api/botharness';
  for (const method of ['channelChanges', 'channelJournalPage', 'channelTimeline']) {
    expect(answerLimit(`${api}/${method}`, true)).toBe(BODY_LIMIT);
    expect(answerLimit(`${api}/${method}?x=1`, true)).toBe(BODY_LIMIT);
    for (const other of [
      `${api}/${method}s`,
      `${api}/${method}/x`,
      `${api}/x/${method}`,
      `${api}/x?${api}/${method}`,
      `/botharness-device/api/other/${method}`,
    ])
      expect(answerLimit(other, true)).toBe(RELAY_ANSWER_LIMIT);
  }
  expect(answerLimit(`${api}/memorySnapshot`, false)).toBe(BODY_LIMIT);
});
