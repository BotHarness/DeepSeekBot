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
  budgetChannelTimeline,
  pageChannelJournal,
  type ChannelChangeCursor,
  type ChannelTimelinePage,
  type ChannelTimelineRequest,
} from '../src/channels/timeline.js';
import { LIST_PAGE_BYTES } from '../src/kernel/answer-budget.js';
import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { heavyChannel, profileText, type ChatProfile } from './channel-sync-fixtures.js';

const RELAY_ANSWER_LIMIT = 600 * 1024;
const PAGE_CEILING = LIST_PAGE_BYTES + 4 * 1024;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const PROFILES: ChatProfile[] = ['dm-mixed', 'group-bots-zh'];
const COUNT = 400;

describe('chat sync byte budget (#6260)', () => {
  for (const profile of PROFILES) {
    it(`${profile}: every chat sync page stays under the budget and pages everything`, async () => {
      const { channels, channelId, start } = await heavyChannel(profile, COUNT);
      const all = Array.from({ length: COUNT }, (_, i) => `m-${String(i).padStart(6, '0')}`);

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

      {
        const read = async (request: Parameters<typeof readChannelTimeline>[2]) => {
          const { page } = await readChannelTimeline(host, channelId, request, wireMessage);
          expect(page.entries.length).toBeGreaterThan(0);
          return page;
        };
        const ids = (page: { entries: readonly { id: string }[] }) =>
          page.entries.map((message) => message.id);
        for (const request of [
          { opening: true },
          { direction: 'around', around: 'm-000200', opening: true },
        ] as const) {
          const opened = await read(request);
          const kept = ids(opened);
          const first = all.indexOf(kept[0]!);
          expect(kept).toEqual(all.slice(first, first + kept.length));
          expect(opened.hasOlder).toBe(first > 0);
          expect(opened.hasNewer).toBe(first + kept.length < COUNT);
          expect(kept).toContain('around' in request ? request.around : all.at(-1));
        }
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
        if (at > 0) expect(page.hasNewer).toBe(false);
        const next = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
          direction: 'older',
          cursor: page.olderCursor!,
        })!;
        const previous = Number(page.entries[0]!.id.slice(2)) - 1;
        expect(next.entries.at(-1)!.id).toBe(`m-${String(previous).padStart(6, '0')}`);
      }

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
    const { channels, channelId, start, append, port } = await heavyChannel('dm-mixed', 4);
    await append(4, { human: false, chars: 240_000, lang: 'zh' });
    port.transaction(
      (db) => {
        for (let i = 0; i < 25; i++)
          db.prepare(
            "INSERT INTO channel_changes (channel_id, message_id, kind) VALUES (?, 'm-000004', 'message'), (?, NULL, 'read')",
          ).run(channelId, channelId);
      },
      ['channel-changes'],
    );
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

describe('budget edges', () => {
  it('counts more than the body when it trims an opening page', async () => {
    const { channels, channelId, append } = await heavyChannel('dm-mixed', 0);
    for (let i = 0; i < 9; i++)
      await append(
        i,
        { human: true, chars: 40, lang: 'en' },
        {
          author: { kind: 'bot', slug: 'ada' },
          toolApprovalRequest: {
            sessionId: 's',
            callId: `c${i}`,
            toolName: 'Bash',
            cwd: '/',
            input: 'x'.repeat(100_000),
            role: 'orchestrator',
          },
        },
      );
    const read = (request: ChannelTimelineRequest) => {
      const page = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, request)!;
      expect(bytes(page)).toBeLessThanOrEqual(PAGE_CEILING);
      return [page.entries.map((entry) => entry.id), page.hasOlder, page.hasNewer];
    };
    expect(read({ opening: true })).toEqual([['m-000007', 'm-000008'], true, false]);
    expect(read({ direction: 'around', around: 'm-000004', opening: true })).toEqual([
      ['m-000004', 'm-000005'],
      true,
      true,
    ]);
    expect(read({ direction: 'around', around: 'm-000008', opening: true })).toEqual([
      ['m-000007', 'm-000008'],
      true,
      false,
    ]);
  });

  it('converges when messages are purged, removed and edited between change pages', async () => {
    const { channels, channelId, start, append, port } = await heavyChannel('dm-mixed', 0);
    const COUNT = 90;
    for (let i = 0; i < COUNT; i++) await append(i, { human: true, chars: 8_000, lang: 'en' });
    const id = (i: number) => `m-${String(i).padStart(6, '0')}`;
    const change = (sql: string, i: number) =>
      port.transaction(
        (db) =>
          db
            .prepare(
              `${sql} source_event_id = (SELECT source_event_id FROM channel_placements WHERE channel_id = ? AND message_id = ?)`,
            )
            .run(channelId, id(i)),
        ['messaging'],
      );
    const purge = (i: number) =>
      change(
        `UPDATE source_events SET body = '', payload_json = json_set(payload_json, '$.contentPurge', json('{"actor":"local-human"}')) WHERE`,
        i,
      );
    const edit = (i: number) => change(`UPDATE source_events SET body = 'edited ${i}' WHERE`, i);
    const remove = (i: number) => change('DELETE FROM channel_placements WHERE', i);

    const held = new Map<string, string>();
    const order: string[] = [];
    let cursor: ChannelChangeCursor = start;
    let pages = 0;
    for (;;) {
      const answer = channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, {
        sinceSeq: cursor.seq,
        epoch: cursor.epoch,
      });
      if (answer === undefined || answer.reset) throw new Error('unexpected reset');
      expect(bytes(answer)).toBeLessThanOrEqual(PAGE_CEILING);
      expect(answer.cursor.seq).toBeGreaterThan(cursor.seq);
      for (const { message } of answer.upserts) {
        if (!held.has(message.id)) order.push(message.id);
        held.set(message.id, message.body);
      }
      for (const gone of [...answer.tombstones, ...answer.removed]) held.delete(gone);
      cursor = answer.cursor;
      pages += 1;
      if (pages === 1) {
        expect(held.has(id(3))).toBe(true);
        expect(held.has(id(80))).toBe(false);
        for (const at of [1, 80]) purge(at);
        for (const at of [2, 81]) remove(at);
        for (const at of [3, 82]) edit(at);
      }
      if (!answer.hasMore) break;
    }
    expect(pages).toBeGreaterThan(2);
    expect(order).toEqual(order.toSorted());

    const walked = new Map<string, string>();
    let before: number | undefined;
    for (;;) {
      const page = channels.readHumanJournalPage(OWNER_HUMAN_CONTEXT, channelId, {
        through: channels.revision(channelId),
        limit: 200,
        ...(before === undefined ? {} : { before }),
      })!;
      expect(bytes(page)).toBeLessThanOrEqual(PAGE_CEILING);
      for (const { message } of page.entries) {
        expect(walked.has(message.id)).toBe(false);
        walked.set(message.id, message.body);
      }
      if (!page.hasOlder) break;
      before = page.entries[0]!.revision;
    }
    expect(walked.size).toBe(COUNT - 2);
    expect(walked.get(id(82))).toBe('edited 82');
    for (const at of [1, 80]) walked.delete(id(at));
    expect(new Map([...held].toSorted())).toEqual(new Map([...walked].toSorted()));
  }, 60_000);

  it('sends purges ahead of the budget, without the ids of messages a person cannot see', async () => {
    const { channels, channelId, append, port } = await heavyChannel('dm-mixed', 8);
    const id = (i: number) => `m-${String(i).padStart(6, '0')}`;
    const missedFrom = channels.changeCursor!();
    for (let i = 8; i < 40; i++) await append(i, { human: true, chars: 200_000, lang: 'en' });
    const purge = (i: number) =>
      port.transaction(
        (db) =>
          db
            .prepare(
              `UPDATE source_events SET body = '', payload_json = json_set(payload_json, '$.contentPurge', json('{"actor":"local-human"}')) WHERE source_event_id = (SELECT source_event_id FROM channel_placements WHERE channel_id = ? AND message_id = ?)`,
            )
            .run(channelId, id(i)),
        ['messaging'],
      );
    for (const i of [1, 5, 39]) purge(i);
    const read = (since: ChannelChangeCursor) => {
      const page = channels.readHumanChanges!(OWNER_HUMAN_CONTEXT, channelId, {
        sinceSeq: since.seq,
        epoch: since.epoch,
      })!;
      if (page.reset) throw new Error('unexpected reset');
      return page;
    };
    const walk = () => {
      const pages = [read(missedFrom)];
      while (pages.at(-1)!.hasMore) pages.push(read(pages.at(-1)!.cursor));
      return pages;
    };

    const pages = walk();
    expect(pages.length).toBeGreaterThan(20);
    expect(pages[0]!.tombstones.toSorted()).toEqual([id(1), id(5), id(39)]);
    expect(pages[0]!.upserts.map((entry) => entry.message.id)).toEqual([id(8)]);
    for (const [index, page] of pages.entries()) {
      expect(new Set(page.tombstones).size).toBe(page.tombstones.length);
      expect(page.upserts.map((entry) => entry.message.id)).not.toContain(id(39));
      if (index > 0) expect(page.cursor.seq).toBeGreaterThan(pages[index - 1]!.cursor.seq);
    }
    expect(pages.flatMap((page) => page.upserts.map((entry) => entry.message.id))).toEqual(
      Array.from({ length: 31 }, (_, i) => id(i + 8)),
    );

    port.transaction(
      (db) =>
        db
          .prepare(
            'UPDATE channel_human_members SET visible_from_revision = 4 WHERE channel_id = ?',
          )
          .run(channelId),
      ['messaging'],
    );
    const limited = walk();
    expect(limited[0]!.tombstones.toSorted()).toEqual([id(5), id(39)]);
    for (const page of limited) expect(page.tombstones).not.toContain(id(1));
  });

  it('leaves a request that opts out of the budget whole', async () => {
    const { channels, channelId } = await heavyChannel('group-bots-zh', 120);
    const page = channels.readHumanTimeline(OWNER_HUMAN_CONTEXT, channelId, {
      direction: 'around',
      around: 'm-000060',
      olderLimit: 50,
      newerLimit: 50,
      maxBytes: Number.POSITIVE_INFINITY,
    })!;
    expect(page.entries).toHaveLength(101);
    expect(bytes(page)).toBeGreaterThan(RELAY_ANSWER_LIMIT);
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
    const large = Array.from({ length: 10 }, (_, i) => message(`m${i}`, 80_000));
    const page = pageChannelJournal('c', large, { through: 10 })!;
    expect(page.entries.map((entry) => entry.revision)).toEqual([8, 9, 10]);
    expect(page.hasOlder).toBe(true);
    const older = pageChannelJournal('c', large, { through: 10, before: 8 })!;
    expect(older.entries.map((entry) => entry.revision)).toEqual([5, 6, 7]);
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
    expect(budget(one * 100).entries).toEqual(messages);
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
