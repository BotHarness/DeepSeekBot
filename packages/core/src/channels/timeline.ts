import { takeWithinBytes } from '../kernel/answer-budget.js';
import type { ChannelMessage } from './channel.js';

export const DEFAULT_MESSAGE_PAGE = 50;
export const MAX_MESSAGE_PAGE = 200;
const OPENING_TEXT_LIMIT = 32 * 1024;
export const PROJECTION_CHUNK = 32;

export function* projectInChunks<T, R>(
  items: readonly T[],
  project: (chunk: readonly T[]) => Iterable<R>,
): Generator<R> {
  for (let at = 0; at < items.length; at += PROJECTION_CHUNK)
    yield* project(items.slice(at, at + PROJECTION_CHUNK));
}

export type TimelineDirection = 'older' | 'newer' | 'around';

export interface ChannelTimelineRequest {
  direction?: TimelineDirection | undefined;
  cursor?: string | undefined;
  around?: string | undefined;
  limit?: number | undefined;
  olderLimit?: number | undefined;
  newerLimit?: number | undefined;
  opening?: boolean | undefined;
  maxBytes?: number | undefined;
}

export interface ChannelTimelinePage {
  entries: ChannelMessage[];
  olderCursor: string | null;
  newerCursor: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
}

interface CursorValue {
  v: 1;
  channelId: string;
  at: string;
  id: string;
}

function encodeCursor(channelId: string, message: ChannelMessage): string {
  return Buffer.from(
    JSON.stringify({ v: 1, channelId, at: message.at, id: message.id } satisfies CursorValue),
  ).toString('base64url');
}

export function timelineCursorAnchor(
  channelId: string,
  cursor: string,
): Pick<ChannelMessage, 'id' | 'at'> | undefined {
  if (cursor.length > 2048) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof value !== 'object' || value === null) return undefined;
    const decoded = value as Partial<CursorValue>;
    if (
      decoded.v !== 1 ||
      decoded.channelId !== channelId ||
      typeof decoded.id !== 'string' ||
      typeof decoded.at !== 'string'
    )
      return undefined;
    return { id: decoded.id, at: decoded.at };
  } catch {
    return undefined;
  }
}

function cursorIndex(
  channelId: string,
  messages: readonly ChannelMessage[],
  cursor: string,
): number {
  const anchor = timelineCursorAnchor(channelId, cursor);
  return anchor === undefined
    ? -1
    : messages.findIndex((message) => message.id === anchor.id && message.at === anchor.at);
}

export interface ChannelJournalEntry {
  channelId: string;
  message: ChannelMessage;
  revision: number;
}

export interface ChannelJournalPage {
  entries: ChannelJournalEntry[];
  olderCursor: string | null;
  hasOlder: boolean;
}

export interface ChannelFilesRequest {
  before?: number | undefined;
  limit?: number | undefined;
}

export interface ChannelFilesPage {
  entries: ChannelJournalEntry[];
  nextBefore?: number;
}

export const CHANNEL_FILES_LIMIT = 50;
export const CHANNEL_FILES_MAX = 100;
export const CHANNEL_FILES_SCAN = 2000;
export interface ChannelChangesRequest {
  sinceSeq: number;
  epoch?: string | undefined;
  limit?: number | undefined;
}

export interface ChannelChangeCursor {
  epoch: string;
  seq: number;
}

export type ChannelChanges =
  | { reset: true; cursor: ChannelChangeCursor }
  | {
      reset?: never;
      upserts: ChannelJournalEntry[];
      removed: string[];
      tombstones: string[];
      channelChanged: boolean;
      readChanged: boolean;
      cursor: ChannelChangeCursor;
      hasMore: boolean;
    };

export type ChangedChannels =
  | { reset: true; cursor: ChannelChangeCursor }
  | { reset?: never; channelIds: string[]; all: boolean; cursor: ChannelChangeCursor };

export const CHANNEL_CHANGES_LIMIT = 200;
export const CHANNEL_CHANGES_MAX = 1000;
export const CHANNEL_CHANGES_PURGE_LOOKAHEAD = 20 * CHANNEL_CHANGES_LIMIT;
export const CHANNEL_CHANGES_RETAINED_MS = 30 * 24 * 60 * 60 * 1000;

export interface ChannelJournalRequest {
  through: number;
  before?: number | undefined;
  limit?: number | undefined;
  visibleFrom?: number | undefined;
}

export function pageChannelJournal(
  channelId: string,
  messages: readonly ChannelMessage[],
  request: ChannelJournalRequest,
): ChannelJournalPage | undefined {
  return pageChannelJournalRange(channelId, messages.length, request, (first, last) =>
    messages.slice(first - 1, last).map((message, index) => ({ message, revision: first + index })),
  );
}

export function pageChannelJournalRange(
  channelId: string,
  revision: number,
  request: ChannelJournalRequest,
  load: (first: number, last: number) => readonly Omit<ChannelJournalEntry, 'channelId'>[],
): ChannelJournalPage | undefined {
  const { through, before } = request;
  if (!Number.isSafeInteger(through) || through < 0 || through > revision) return undefined;
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return undefined;
  const limit = Math.max(1, Math.min(request.limit ?? DEFAULT_MESSAGE_PAGE, MAX_MESSAGE_PAGE));
  const floor = Math.max(1, request.visibleFrom ?? 1);
  const last = before === undefined ? through : Math.min(through, before - 1);
  const first = Math.max(floor, last - limit + 1);
  const newestFirst = function* (): Generator<ChannelJournalEntry> {
    for (let high = last; high >= first; high -= PROJECTION_CHUNK)
      for (const entry of load(Math.max(first, high - PROJECTION_CHUNK + 1), high).toReversed())
        yield { channelId, ...entry };
  };
  const { rows, more } = takeWithinBytes(newestFirst(), Number.POSITIVE_INFINITY);
  const entries = rows.toReversed();
  return {
    entries,
    olderCursor: entries[0] === undefined ? null : encodeCursor(channelId, entries[0].message),
    hasOlder: entries.length > 0 && (first > floor || more),
  };
}

export function budgetChannelTimeline(
  channelId: string,
  page: ChannelTimelinePage,
  request: ChannelTimelineRequest = {},
  project: (messages: readonly ChannelMessage[]) => readonly ChannelMessage[] = (messages) =>
    messages,
): ChannelTimelinePage {
  const { entries } = page;
  if (entries.length === 0) return page;
  const pivot =
    request.direction === 'newer'
      ? 0
      : request.direction === 'around'
        ? entries.findIndex((message) => message.id === request.around)
        : entries.length;
  const newer = entries.length - pivot;
  const byPriority = [...entries.slice(pivot), ...entries.slice(0, pivot).toReversed()];
  const { rows } = takeWithinBytes(
    projectInChunks(byPriority, project),
    Number.POSITIVE_INFINITY,
    request.maxBytes,
  );
  const kept = [...rows.slice(newer).toReversed(), ...rows.slice(0, newer)];
  return {
    entries: kept,
    olderCursor: encodeCursor(channelId, kept[0]!),
    newerCursor: encodeCursor(channelId, kept.at(-1)!),
    hasOlder: page.hasOlder || Math.max(rows.length, newer) < entries.length,
    hasNewer: page.hasNewer || rows.length < newer,
  };
}

export function pageChannelTimeline(
  channelId: string,
  messages: readonly ChannelMessage[],
  request: ChannelTimelineRequest = {},
): ChannelTimelinePage | undefined {
  const limit = Math.max(1, Math.min(request.limit ?? DEFAULT_MESSAGE_PAGE, MAX_MESSAGE_PAGE));
  let start: number;
  let end: number;
  let anchor: number | undefined;
  if (request.direction === 'around') {
    const target = messages.findIndex((message) => message.id === request.around);
    if (target < 0) return undefined;
    anchor = target;
    const older = Math.max(0, Math.min(request.olderLimit ?? 20, MAX_MESSAGE_PAGE));
    const newer = Math.max(0, Math.min(request.newerLimit ?? 20, MAX_MESSAGE_PAGE));
    start = Math.max(0, target - older);
    end = Math.min(messages.length, target + newer + 1);
  } else if (request.direction === 'older' || request.direction === 'newer') {
    if (request.cursor === undefined) return undefined;
    const anchor = cursorIndex(channelId, messages, request.cursor);
    if (anchor < 0) return undefined;
    start = request.direction === 'older' ? Math.max(0, anchor - limit) : anchor + 1;
    end = request.direction === 'older' ? anchor : Math.min(messages.length, start + limit);
  } else {
    end = messages.length;
    start = Math.max(0, end - limit);
  }
  if (
    request.opening &&
    start < end &&
    (request.direction === undefined || request.direction === 'around')
  ) {
    const center = anchor ?? end - 1;
    let left = center;
    let right = center + 1;
    let remaining = OPENING_TEXT_LIMIT - messages[center]!.body.length;
    while (left > start || right < end) {
      const previousLeft = left;
      const previousRight = right;
      if (right < end && messages[right]!.body.length <= remaining) {
        remaining -= messages[right]!.body.length;
        right++;
      }
      if (left > start && messages[left - 1]!.body.length <= remaining) {
        left--;
        remaining -= messages[left]!.body.length;
      }
      if (previousLeft === left && previousRight === right) break;
    }
    start = left;
    end = right;
  }
  const entries = messages.slice(start, end);
  return {
    entries,
    olderCursor: entries[0] === undefined ? null : encodeCursor(channelId, entries[0]),
    newerCursor: entries.at(-1) === undefined ? null : encodeCursor(channelId, entries.at(-1)!),
    hasOlder: start > 0,
    hasNewer: end < messages.length,
  };
}
