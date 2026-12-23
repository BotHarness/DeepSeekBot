import { expect, it } from 'vitest';

import type {
  ChannelChangeCursor,
  ChannelJournalPage,
  ChannelTimelinePage,
  ChannelTimelineRequest,
} from '../src/channels/timeline.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { LIST_PAGE_BYTES } from '../src/kernel/answer-budget.js';
import { heavyChannel } from './channel-sync-fixtures.js';

const KiB = 1024;
const SIZES = [1, 700, 2, 3072, 1, 1, 200, 200, 90, 90, 90, 90, 300, 257, 1, 20, 20].map(
  (size) => size * KiB,
);
const id = (index: number) => `m-${String(index).padStart(6, '0')}`;
const rowBytes = (rows: readonly unknown[]) =>
  rows.reduce<number>((total, row) => total + Buffer.byteLength(JSON.stringify(row)), 0);

async function mixedChannel() {
  const scene = await heavyChannel('dm-mixed', 0);
  for (const [index, chars] of SIZES.entries())
    await scene.append(index, { human: index % 2 === 0, chars, lang: 'en' });
  return scene;
}

function pageLog() {
  const oversized: string[] = [];
  let shared = 0;
  return {
    check(rows: readonly unknown[], name: string) {
      expect(rows.length).toBeGreaterThan(0);
      if (rows.length > 1) shared += 1;
      if (rowBytes(rows) <= LIST_PAGE_BYTES) return;
      expect({ name, rows: rows.length }).toEqual({ name, rows: 1 });
      oversized.push(name);
    },
    expectBothKinds() {
      expect(shared).toBeGreaterThan(0);
      expect(oversized).toContain(id(1));
      expect(oversized).toContain(id(3));
    },
  };
}

it('channelChanges: rows over the budget are always one row', async () => {
  const { channels, channelId, start } = await mixedChannel();
  for (const limit of [undefined, 5, 1000]) {
    const pages = pageLog();
    let cursor: ChannelChangeCursor = start;
    for (;;) {
      const page = channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, {
        sinceSeq: cursor.seq,
        epoch: cursor.epoch,
        limit,
      });
      if (page === undefined || page.reset) throw new Error('unexpected reset');
      const rows = [...page.upserts, ...page.tombstones, ...page.removed];
      if (rows.length > 0) pages.check(rows, page.upserts[0]!.message.id);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    pages.expectBothKinds();
  }
});

it('channelJournalPage: rows over the budget are always one row', async () => {
  const { channels, channelId } = await mixedChannel();
  const pages = pageLog();
  const through = channels.revision(channelId)!;
  for (let before = through + 1; before > 1; before -= 1)
    for (const limit of [50, 200]) {
      const page: ChannelJournalPage = channels.readHumanJournalPage(
        OWNER_HUMAN_CONTEXT,
        channelId,
        { through, before, limit },
      )!;
      pages.check(page.entries, page.entries[0]!.message.id);
    }
  pages.expectBothKinds();
});

it.each(['newer', 'older', 'around', 'opening', 'opening around'] as const)(
  'channelTimeline %s: rows over the budget are always one row',
  async (kind) => {
    const { channels, channelId, append } = await mixedChannel();
    const pages = pageLog();
    const read = (request: ChannelTimelineRequest): ChannelTimelinePage =>
      channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, request)!;
    const check = (page: ChannelTimelinePage) => pages.check(page.entries, page.entries[0]!.id);

    if (kind === 'opening') {
      check(read({ opening: true, limit: 200 }));
      for (const [index, chars] of [700, 3072].entries()) {
        const at = SIZES.length + index;
        await append(at, { human: true, chars: chars * KiB, lang: 'en' });
        const page = read({ opening: true, limit: 200 });
        check(page);
        expect(page.entries.map((entry) => entry.id)).toEqual([id(at)]);
      }
      return;
    }
    for (const index of SIZES.keys()) {
      const anchor = {
        direction: 'around',
        around: id(index),
        olderLimit: 0,
        newerLimit: 0,
      } as const;
      if (kind === 'around') check(read({ ...anchor, olderLimit: 200, newerLimit: 200 }));
      else if (kind === 'opening around')
        check(read({ ...anchor, olderLimit: 200, newerLimit: 200, opening: true }));
      else {
        const { olderCursor } = read(anchor);
        const page = read({ direction: kind, cursor: olderCursor!, limit: 200 });
        if (page.entries.length > 0) check(page);
      }
    }
    pages.expectBothKinds();
  },
);
