import { describe, expect, it } from 'vitest';
import {
  readChannelChanges,
  readChannelJournal,
  readChannelTimeline,
  wireMessage,
  type ChannelHost,
} from '@botharness/host-client/channel-messages';

import type { ChannelMessage } from '../src/channels/channel.js';
import {
  CHANNEL_PAGE_MAX_BYTES,
  budgetChannelTimeline,
  pageChannelJournal,
  type ChannelChangeCursor,
  type ChannelTimelinePage,
} from '../src/channels/timeline.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { heavyChannel, profileText, type ChatProfile } from './channel-sync-fixtures.js';

// #6262: the encrypted gateway refuses a relayed answer above this many bytes.
const RELAY_ANSWER_LIMIT = 600 * 1024;
// A budgeted page carries at most the budget in messages plus its envelope and cursors.
const PAGE_CEILING = CHANNEL_PAGE_MAX_BYTES + 4 * 1024;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const PROFILES: ChatProfile[] = ['dm-mixed', 'group-bots-zh'];
const COUNT = 400;

describe('chat sync byte budget (#6260)', () => {
  for (const profile of PROFILES) {
    // One 400-message build per profile; the helpers close the database after each test.
    it(`${profile}: every chat sync page stays under the budget and pages everything`, async () => {
      const { channels, channelId, start } = await heavyChannel(profile, COUNT);
      const all = Array.from({ length: COUNT }, (_, i) => `m-${String(i).padStart(6, '0')}`);

      // The phone and Web readers below are unchanged since v1.8.0, so these loops are what a
      // 1.8.0 client does against this Host; each answer is measured as the RPC returns it.
      let answerBytes = 0;
      const host: ChannelHost = {
        call: async (method, args) => {
          const request = args as never;
          const answer =
            method === 'channelChanges'
              ? channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, request)
              : method === 'channelJournalPage'
                ? channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, request)
                : {
                    page: channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, request),
                    revision: channels.revision(channelId),
                  };
          answerBytes = bytes(answer);
          expect(answerBytes).toBeLessThanOrEqual(RELAY_ANSWER_LIMIT);
          expect(answerBytes).toBeLessThanOrEqual(PAGE_CEILING);
          return structuredClone(answer);
        },
      };

      // channelChanges pages a full catch-up within the 1.8.0 phone's 20-page loop.
      {
        let cursor: ChannelChangeCursor = start;
        const seen = new Set<string>();
        let pages = 0;
        for (;;) {
          const answer = await readChannelChanges(host, channelId, cursor, wireMessage);
          if (answer.reset) throw new Error('unexpected reset');
          pages += 1;
          expect(answer.cursor.seq).toBeGreaterThan(cursor.seq);
          for (const entry of answer.upserts) seen.add(entry.message.id);
          cursor = answer.cursor;
          if (!answer.hasMore) break;
        }
        expect(seen.size).toBe(COUNT);
        expect(pages).toBeLessThanOrEqual(20);
      }

      // channelJournalPage (phone chat 50, Files view 100) keeps the newest entries that fit and
      // pages to the start the way both clients do: the next `before` is the first revision.
      {
        const through = channels.revision(channelId);
        for (const limit of [50, 100, 200]) {
          const revisions: number[] = [];
          let before: number | undefined;
          for (;;) {
            const page = await readChannelJournal(
              host,
              channelId,
              { through, limit, ...(before === undefined ? {} : { before }) },
              wireMessage,
            );
            expect(page.entries.length).toBeGreaterThan(0);
            expect(page.entries.at(-1)!.revision).toBe((before ?? through + 1) - 1);
            revisions.unshift(...page.entries.map((entry) => entry.revision));
            if (!page.hasOlder) break;
            before = page.entries[0]!.revision;
          }
          expect(revisions).toEqual(Array.from({ length: through }, (_, index) => index + 1));
        }
      }

      // channelTimeline (Web) pages older and newer by cursor.
      {
        const read = async (request: Parameters<typeof readChannelTimeline>[2]) => {
          const { page } = await readChannelTimeline(host, channelId, request, wireMessage);
          expect(page.entries.length).toBeGreaterThan(0);
          return page;
        };
        const ids = (page: { entries: readonly { id: string }[] }) =>
          page.entries.map((message) => message.id);
        let page = await read({ limit: 200 });
        expect(page.hasNewer).toBe(false);
        expect(page.entries.at(-1)!.id).toBe(all.at(-1));
        const older = ids(page);
        while (page.hasOlder) {
          page = await read({ direction: 'older', cursor: page.olderCursor!, limit: 200 });
          older.unshift(...ids(page));
        }
        expect(older).toEqual(all);

        page = await read({ direction: 'around', around: all[0]!, olderLimit: 0, newerLimit: 0 });
        const newer = ids(page);
        while (page.hasNewer) {
          page = await read({ direction: 'newer', cursor: page.newerCursor!, limit: 200 });
          newer.push(...ids(page));
        }
        expect(newer).toEqual(all);
        expect(answerBytes).toBeGreaterThan(0);
      }

      // channelTimeline around keeps the anchor and drops the older side first.
      {
        const anchor = 'm-000200';
        const page = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
          direction: 'around',
          around: anchor,
          olderLimit: 200,
          newerLimit: 200,
        })!;
        expect(bytes(page)).toBeLessThanOrEqual(PAGE_CEILING);
        const at = page.entries.findIndex((message) => message.id === anchor);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(page.hasOlder).toBe(true);
        // Older messages stay only when every newer one fit.
        if (at > 0) expect(page.hasNewer).toBe(false);
        const next = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
          direction: 'older',
          cursor: page.olderCursor!,
        })!;
        const previous = Number(page.entries[0]!.id.slice(2)) - 1;
        expect(next.entries.at(-1)!.id).toBe(`m-${String(previous).padStart(6, '0')}`);
      }

      // Near the tail every newer message fits, so the older side fills the rest.
      {
        const page = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
          direction: 'around',
          around: 'm-000396',
          olderLimit: 200,
          newerLimit: 200,
        })!;
        expect(bytes(page)).toBeLessThanOrEqual(PAGE_CEILING);
        expect(page.entries.at(-1)!.id).toBe(all.at(-1));
        expect(page.entries.length).toBeGreaterThan(4);
        expect([page.hasOlder, page.hasNewer]).toEqual([true, false]);
      }
    }, 60_000);
  }

  it('delivers a message larger than the budget on its own page', async () => {
    const { channels, channelId, start, append } = await heavyChannel('dm-mixed', 4);
    // About 720 KB of Chinese text: bigger than the budget and than the relay cap.
    await append(4, { human: false, chars: 240_000, lang: 'zh' });
    await append(5, { human: true, chars: 40, lang: 'en' });
    const huge = 'm-000004';

    const through = channels.revision(channelId);
    const journal = channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, { through })!;
    expect(journal.entries.map((entry) => entry.message.id)).toEqual(['m-000005']);
    const alone = channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, {
      through,
      before: journal.entries[0]!.revision,
    })!;
    expect(alone.entries.map((entry) => entry.message.id)).toEqual([huge]);
    expect(alone.hasOlder).toBe(true);
    // The at-least-one rule keeps it deliverable, but this answer still exceeds the relay cap.
    expect(bytes(alone)).toBeGreaterThan(RELAY_ANSWER_LIMIT);

    const around = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
      direction: 'around',
      around: huge,
    })!;
    expect(around.entries.map((message) => message.id)).toEqual([huge]);
    expect([around.hasOlder, around.hasNewer]).toEqual([true, true]);

    const ids: string[][] = [];
    let cursor: ChannelChangeCursor = start;
    for (;;) {
      const answer = channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, {
        sinceSeq: cursor.seq,
        epoch: cursor.epoch,
      });
      if (answer === undefined || answer.reset) throw new Error('unexpected reset');
      ids.push(answer.upserts.map((entry) => entry.message.id));
      cursor = answer.cursor;
      if (!answer.hasMore) break;
    }
    expect(ids).toContainEqual([huge]);
    expect(ids.flat().toSorted()).toEqual(
      Array.from({ length: 6 }, (_, i) => `m-${String(i).padStart(6, '0')}`),
    );
  });
});

describe('budget helpers', () => {
  const message = (id: string, chars = 100): ChannelMessage => ({
    id,
    at: '2026-12-06T00:00:00.000Z',
    author: { kind: 'human' },
    body: profileText('en', chars, 0),
  });
  const messages = Array.from({ length: 10 }, (_, i) => message(`m${i}`, 1_000));
  const one = bytes(messages[0]) + 1;

  it('trims a journal page to its newest entries', () => {
    const page = pageChannelJournal('c', messages, { through: 10, maxBytes: one * 3 + 200 })!;
    expect(page.entries.map((entry) => entry.revision)).toEqual([8, 9, 10]);
    expect(page.hasOlder).toBe(true);
  });

  it('keeps the newer side of an around page before the older side', () => {
    const page: ChannelTimelinePage = {
      entries: messages,
      olderCursor: null,
      newerCursor: null,
      hasOlder: false,
      hasNewer: false,
    };
    const budget = (maxBytes: number) =>
      budgetChannelTimeline('c', page, { direction: 'around', around: 'm4', maxBytes });
    const ids = (value: ChannelTimelinePage) => value.entries.map((entry) => entry.id);
    expect(ids(budget(one * 3))).toEqual(['m4', 'm5', 'm6']);
    expect(budget(one * 3).hasNewer).toBe(true);
    expect(budget(one * 3).hasOlder).toBe(true);
    expect(ids(budget(one * 8))).toEqual(['m2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']);
    expect(budget(one * 8).hasNewer).toBe(false);
    expect(ids(budget(1))).toEqual(['m4']);
    expect(budget(one * 100)).toBe(page);
  });

  it('keeps the oldest entries of a newer page', () => {
    const page: ChannelTimelinePage = {
      entries: messages,
      olderCursor: null,
      newerCursor: null,
      hasOlder: true,
      hasNewer: false,
    };
    const trimmed = budgetChannelTimeline('c', page, { direction: 'newer', maxBytes: one * 2 });
    expect(trimmed.entries.map((entry) => entry.id)).toEqual(['m0', 'm1']);
    expect([trimmed.hasOlder, trimmed.hasNewer]).toEqual([true, true]);
  });
});
