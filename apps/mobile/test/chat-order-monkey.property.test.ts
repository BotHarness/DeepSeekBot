import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createHostClient, type HostClient } from '@botharness/host-client/client';
import { openLocalStore } from '@botharness/host-client/local-store';
import { chatList } from '../src/ui/chat/conversations';
import { FakeHost } from '../../../packages/host-client/test/fake-host.js';
import { nodeSqlConnection } from './node-sql-connection';
import { ROUTE, until } from './host-client-fixtures';

const IDS = ['g1', 'g2', 'g3', 'g4'];

const channels = IDS.map((id, index) => ({
  id,
  type: 'group',
  name: `L0${index + 1}`,
  members: [],
  updatedAt: `2026-12-26T08:0${index}:00.000Z`,
}));

type Layout = {
  pins: string[];
  hidden: string[];
  section: string[];
  sortMode: 'manual' | 'updated';
};

const some = fc.subarray(IDS);
const layouts: fc.Arbitrary<Layout> = fc.record({
  pins: some,
  hidden: fc.subarray(IDS, { maxLength: 2 }),
  section: some,
  sortMode: fc.constantFrom('manual', 'updated'),
});

const plain: Layout = { pins: [], hidden: [], section: [], sortMode: 'updated' };
const pinned: Layout = { ...plain, pins: ['g1'] };

const steps = fc.oneof(
  fc.record({
    kind: fc.constant('arrange' as const),
    saved: fc.boolean(),
    closed: fc.boolean(),
    layouts: fc.array(layouts, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({ kind: fc.constant('relaunch' as const) }),
  fc.record({ kind: fc.constant('relaunch offline' as const) }),
);

const rosterOf = (layout: Layout) => ({
  pins: layout.pins,
  hidden: layout.hidden,
  sections: [{ id: 's1', name: 'Work', channelIds: layout.section }],
  sectionOrder: ['s1'],
});

const sortingOf = (layout: Layout) => ({
  namespaces: [{ ns: 'botharness-client', value: { sortMode: layout.sortMode } }],
});

const saves = vi.hoisted(() => {
  let queue: Promise<unknown> = Promise.resolve();
  let release = (): void => {};
  let gate: Promise<void> = Promise.resolve();
  return {
    save: (work: () => Promise<void>): Promise<void> => {
      const next = queue.then(() => gate).then(work);
      queue = next.catch(() => undefined);
      return next;
    },
    hold: () => {
      release();
      gate = new Promise((resolve) => {
        release = resolve;
      });
    },
    finish: async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await queue;
    },
  };
});

vi.mock('../../../packages/host-client/src/channel-list-store', async (original) => {
  const real =
    await original<typeof import('../../../packages/host-client/src/channel-list-store')>();
  return {
    ...real,
    saveListLayout: (...args: Parameters<typeof real.saveListLayout>) =>
      saves.save(() => real.saveListLayout(...args)),
  };
});

function shown(client: HostClient): string[] {
  return chatList(client.getSnapshot().roster, []).map((item) =>
    item.kind === 'row' ? item.key : `section ${JSON.stringify(item)}`,
  );
}

describe('the order of Chats at launch', () => {
  it('starts in the order the last visit ended with, whatever changed before (#6438)', async () => {
    await fc.assert(
      fc.asyncProperty(layouts, fc.array(steps, { maxLength: 6 }), async (first, script) => {
        const store = await openLocalStore(nodeSqlConnection());
        const host = new FakeHost();
        let layout = first;
        let closed = false;
        host.methods.set('list', () => ({ bots: [] }));
        host.methods.set('channels', () => ({ channels }));
        host.methods.set('channelChangeCursor', () => ({ epoch: 'e', seq: 5 }));
        host.methods.set('channelListChanges', () => ({
          channels: [],
          removed: [],
          cursor: { epoch: 'e', seq: 5 },
        }));
        host.methods.set('rosterGet', () => rosterOf(layout));
        host.methods.set('settings/describe', () => sortingOf(layout));
        const launched: HostClient[] = [];
        const launch = (): HostClient => {
          const client = createHostClient({
            routes: [ROUTE],
            credential: host.credential,
            carrier: host.carrier,
            backoff: () => 5,
            timeoutMs: 200,
            localStore: () =>
              closed ? Promise.reject(new Error('closed')) : Promise.resolve(store),
          });
          launched.push(client);
          client.start();
          return client;
        };
        const settled = (client: HostClient) =>
          until(
            client,
            ({ connection, roster }) =>
              connection.status === 'connected' &&
              JSON.stringify(roster?.arrangement) === JSON.stringify(rosterOf(layout)) &&
              roster?.sorting?.sortMode === layout.sortMode,
          );
        const relaunch = async (previous: HostClient, online: boolean): Promise<HostClient> => {
          const before = shown(previous);
          previous.stop();
          await saves.finish();
          host.up = false;
          const next = launch();
          await until(next, (state) => state.roster !== undefined);
          expect(shown(next)).toEqual(before);
          host.up = true;
          if (online) {
            await settled(next);
            expect(shown(next)).toEqual(before);
          }
          return next;
        };
        let client = launch();
        try {
          await settled(client);
          for (const step of [...script, { kind: 'relaunch' as const }]) {
            if (step.kind === 'arrange') {
              await settled(client);
              if (step.saved) await saves.finish();
              saves.hold();
              closed = step.closed;
              for (const next of step.layouts) {
                layout = next;
                await client.refresh();
              }
              await settled(client);
              closed = false;
              if (step.closed) await client.refresh();
            } else client = await relaunch(client, step.kind === 'relaunch');
          }
        } finally {
          for (const each of launched) each.stop();
          await saves.finish();
          await store.close();
        }
      }),
      {
        numRuns: 60,
        examples: [
          [plain, [{ kind: 'arrange', saved: true, closed: false, layouts: [pinned, plain] }]],
          [plain, [{ kind: 'arrange', saved: true, closed: true, layouts: [pinned] }]],
        ],
      },
    );
  }, 60_000);
});
