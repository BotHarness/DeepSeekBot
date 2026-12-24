import { afterEach, describe, expect, it } from 'vitest';

import { createHostClient, type HostClient } from '@botharness/host-client/client';
import { createConversation, type Conversation } from '@botharness/host-client/conversation';
import { openLocalStore, type LocalStore } from '@botharness/host-client/local-store';
import { FakeHost } from '../../../packages/host-client/test/fake-host.js';
import {
  applyStoredChanges,
  createLocalConversationCache,
  redactLocalConversations,
} from '../src/host/local-conversation-cache';
import { createPurgeCaches } from '../src/host/purge-caches';
import { nodeSqlConnection } from './node-sql-connection';

const ROUTE = 'https://studio.tailnet-example.ts.net';
const SLUG = 'bot-59296301f8d044d2b022d8784c5ed3fe';
const DM = `dm-${SLUG}`;
const KEY = JSON.stringify(['computer', 'host-1', SLUG]);
const author = { kind: 'bot', slug: SLUG } as const;
const at = '2026-12-06T00:00:00.000Z';

let client: HostClient | undefined;
let conversation: Conversation | undefined;
let store: LocalStore | undefined;
afterEach(async () => {
  conversation?.stop();
  client?.stop();
  await store?.close();
  client = conversation = store = undefined;
});

const message = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  at,
  author,
  body: `text of ${id}`,
  ...extra,
});
const replyTo = (id: string, original: string) =>
  message(id, { replyTo: original, replyToPreview: { author, body: `text of ${original}` } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fill(db: LocalStore, channelId: string, messages: readonly { id: string }[]) {
  await db.write(async (tx) => {
    for (const [index, value] of messages.entries())
      await tx.run(
        'insert into messages (channel_id, id, revision, entry, purged) values (?, ?, ?, ?, 0)',
        [
          channelId,
          value.id,
          index + 1,
          JSON.stringify({ channelId, revision: index + 1, message: value }),
        ],
      );
  });
}

async function cached(db: LocalStore, channelId: string) {
  const rows = await db.all<{ entry: string }>(
    'select entry from messages where channel_id = ? order by revision',
    [channelId],
  );
  return Object.fromEntries(
    rows.map((row) => {
      const value = JSON.parse(row.entry).message;
      return [value.id, [value.body, value.replyToPreview?.body]];
    }),
  );
}

const searched = async (db: LocalStore, text: string) =>
  (await db.get<{ n: number }>('select count(*) as n from message_text where body match ?', [
    `"${text}"`,
  ]))!.n;

describe('purged originals and the replies that quote them', () => {
  it('clears stored excerpts, also one the previous app left behind, and nothing else', async () => {
    store = await openLocalStore(nodeSqlConnection());
    const left = message('left', { body: '', contentPurge: { actor: 'local-human' } });
    const chat = [
      message('m1'),
      message('kept'),
      left,
      replyTo('r1', 'm1'),
      replyTo('r-left', 'left'),
      replyTo('r-kept', 'kept'),
    ];
    await fill(store, DM, chat);
    await fill(store, 'other', chat);
    await redactLocalConversations(store, [
      { channelId: DM, messageId: 'm1' },
      { channelId: DM, messageId: 'left' },
      { channelId: DM, messageId: 'never cached' },
    ]);
    expect(await cached(store, DM)).toEqual({
      m1: ['', undefined],
      kept: ['text of kept', undefined],
      left: ['', undefined],
      r1: ['text of r1', ''],
      'r-left': ['text of r-left', ''],
      'r-kept': ['text of r-kept', 'text of kept'],
    });
    expect(await cached(store, 'other')).toMatchObject({
      m1: ['text of m1', undefined],
      r1: ['text of r1', 'text of m1'],
      'r-left': ['text of r-left', 'text of left'],
    });
    expect(await searched(store, 'text of r1')).toBe(2);
    expect(await searched(store, 'text of m1')).toBe(1);
  });

  it('clears the excerpt when a change page brings the tombstone', async () => {
    store = await openLocalStore(nodeSqlConnection());
    await fill(store, DM, [message('m1'), replyTo('r1', 'm1')]);
    await store.write((tx) =>
      applyStoredChanges(tx, DM, {
        upserts: [],
        tombstones: ['m1'],
        removed: [],
        cursor: { epoch: 'e', seq: 1 },
      }),
    );
    expect(await cached(store, DM)).toEqual({ m1: ['', undefined], r1: ['text of r1', ''] });
  });

  it.each(['after', 'before'] as const)(
    'does not save a window back that read the cache %s the purge list arrived',
    async (order) => {
      store = await openLocalStore(nodeSqlConnection());
      const db = store;
      const real = createLocalConversationCache({ store: async () => db });
      const host = new FakeHost();
      const channel = host.channel(DM);
      const chat = [message('m1'), message('m2'), replyTo('r1', 'm1'), replyTo('r2', 'm2')];
      for (const value of chat) channel.append(value, false);
      real.write(KEY, {
        entries: chat.map((value, index) => ({
          channelId: DM,
          revision: index + 1,
          message: value,
        })),
        hasOlder: false,
        changes: { epoch: host.log.epoch, seq: host.log.seq },
      });
      await real.flush();

      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const purges = createPurgeCaches(() => ({
        forgetMedia: () => {},
        forgetShared: () => {},
        redactTail: (_host, _purged, placements) => void redactLocalConversations(db, placements),
      }));
      client = createHostClient({
        routes: [ROUTE],
        credential: host.credential,
        carrier: host.carrier,
        backoff: () => 5,
      });
      let readDone = false;
      conversation = createConversation({
        host: client,
        botSlug: SLUG,
        channelId: DM,
        cacheKey: KEY,
        cacheWaitMs: 5_000,
        cache: {
          ...real,
          read: async (key) => {
            const value = await real.read(key);
            readDone = true;
            if (order === 'after') await held;
            return value;
          },
        },
      });
      conversation.start();
      while (!readDone) await sleep(1);
      if (order === 'before') await sleep(10);
      const open = conversation;
      open.redact?.(
        purges.apply(host.hostId, [{ sourceEventId: 's1', channelId: DM, messageId: 'm1' }]),
      );
      release();
      client.start();
      for (let tries = 0; open.getSnapshot().status !== 'live' && tries < 400; tries += 1)
        await sleep(5);
      expect(open.getSnapshot().status).toBe('live');
      const shown = () =>
        Object.fromEntries(open.getSnapshot().messages.map((m) => [m.id, m.replyPreview?.body]));
      expect(shown()).toMatchObject({ r1: '', r2: 'text of m2' });
      channel.append(message('m3'));
      await sleep(450);
      await real.flush();
      expect(await cached(db, DM)).toMatchObject({
        m1: ['', undefined],
        r1: ['text of r1', ''],
        r2: ['text of r2', 'text of m2'],
        m3: ['text of m3', undefined],
      });
    },
  );

  it('clears a long purge list with one pass over the stored messages', async () => {
    const connection = nodeSqlConnection();
    store = await openLocalStore(connection);
    await fill(
      store,
      DM,
      Array.from({ length: 400 }, (_, i) =>
        i % 2 === 0 ? message(`m${i}`) : replyTo(`m${i}`, `m${i - 1}`),
      ),
    );
    const { all, run } = connection;
    const statements: string[] = [];
    connection.all = (sql, params) => (statements.push(sql), all(sql, params));
    connection.run = (sql, params) => (statements.push(sql), run(sql, params));
    await redactLocalConversations(
      store,
      Array.from({ length: 300 }, (_, i) => ({ channelId: DM, messageId: `gone${i}` })),
    );
    expect(statements).toHaveLength(2);
  });
});
