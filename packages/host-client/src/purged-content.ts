import type {
  ChannelWireMessage,
  JournalEntry,
  WireReplyPreview,
} from '@botharness/host-protocol/wire';

export type IsPurged = (channelId: string, messageId: string) => boolean;

export interface PurgedMessage {
  channelId: string;
  messageId: string;
}

const purgeKey = (channelId: string, messageId: string) => `${channelId}\u0000${messageId}`;

export function purgedMessages(): { add(items: readonly PurgedMessage[]): void; has: IsPurged } {
  const keys = new Set<string>();
  return {
    add(items) {
      for (const item of items) keys.add(purgeKey(item.channelId, item.messageId));
    },
    has: (channelId, messageId) => keys.has(purgeKey(channelId, messageId)),
  };
}

const emptyPreview = ({ author }: WireReplyPreview): WireReplyPreview => ({ author, body: '' });

interface CachedQuote {
  messageId: string;
  text?: string;
  note?: string;
  preview?: unknown;
}

function quotesOf(message: ChannelWireMessage): CachedQuote[] {
  const quotes: unknown = Reflect.get(message, 'quotes');
  return Array.isArray(quotes)
    ? quotes.filter((quote) => typeof quote?.messageId === 'string')
    : [];
}

export function withoutPurgedExcerpts(entry: JournalEntry, purged: IsPurged): JournalEntry {
  const { channelId, message } = entry;
  const changes: Record<string, unknown> = {};
  const preview = message.replyToPreview;
  if (
    message.replyTo !== undefined &&
    preview &&
    (preview.body !== '' || preview.media !== undefined) &&
    purged(channelId, message.replyTo)
  )
    changes['replyToPreview'] = emptyPreview(preview);
  const quotes = quotesOf(message);
  const holdsExcerpt = (quote: CachedQuote) =>
    (quote.text !== undefined || quote.preview != null) && purged(channelId, quote.messageId);
  if (quotes.some(holdsExcerpt))
    changes['quotes'] = quotes.map((quote) =>
      holdsExcerpt(quote)
        ? {
            messageId: quote.messageId,
            ...(quote.note === undefined ? {} : { note: quote.note }),
            preview: null,
          }
        : quote,
    );
  const post = message.botChannelPost as Partial<PurgedMessage> | undefined;
  if (
    message.botChannelPostPreview &&
    typeof post?.channelId === 'string' &&
    typeof post.messageId === 'string' &&
    purged(post.channelId, post.messageId)
  )
    changes['botChannelPostPreview'] = '';
  return Object.keys(changes).length === 0
    ? entry
    : { ...entry, message: { ...message, ...changes } };
}

export function blankEntry(entry: JournalEntry): JournalEntry {
  const {
    attachments: _attachments,
    bridgeMedia: _bridgeMedia,
    sessionLinks: _sessionLinks,
    ...message
  } = entry.message;
  return {
    ...entry,
    message: {
      ...message,
      body: '',
      contentPurge: message.contentPurge ?? { actor: 'local-human' },
    },
  };
}

export function withoutPurgedContent(entry: JournalEntry, purged: IsPurged): JournalEntry {
  const { contentPurge, sessionLinks } = entry.message;
  const blanked =
    purged(entry.channelId, entry.message.id) &&
    (contentPurge === undefined || sessionLinks !== undefined)
      ? blankEntry(entry)
      : entry;
  return withoutPurgedExcerpts(blanked, purged);
}
