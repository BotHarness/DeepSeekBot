import { expect, it } from 'vitest';
import type { ChannelWireMessage, JournalEntry } from '@botharness/host-protocol/wire';

import { purgedMessages, withoutPurgedContent, withoutPurgedExcerpts } from '../src/purged-content';

const author = { kind: 'bot', slug: 'ada' } as const;
const entry = (extra: Record<string, unknown>, channelId = 'c1'): JournalEntry => ({
  channelId,
  revision: 2,
  message: {
    id: 'reply',
    at: '2026-12-06T00:00:00.000Z',
    author: { kind: 'human' },
    body: 'my answer',
    ...extra,
  } as ChannelWireMessage,
});
const purged = purgedMessages();
purged.add([{ channelId: 'c1', messageId: 'gone' }]);
const cleared = (value: JournalEntry) => withoutPurgedExcerpts(value, purged.has);

it('empties the excerpt and media of a reply to a purged message and keeps its author', () => {
  const reply = entry({
    replyTo: 'gone',
    replyToPreview: {
      author,
      body: 'secret',
      media: { kind: 'image', count: 1, thumbnail: { name: 'secret.png', mime: 'image/png' } },
    },
  });
  const { message } = cleared(reply);
  expect(message.replyToPreview).toEqual({ author, body: '' });
  expect(message).toMatchObject({ body: 'my answer', replyTo: 'gone' });
  const again = cleared(cleared(reply));
  expect(cleared(again)).toBe(again);
});

it('clears quoted text the way the Host does, and keeps the note', () => {
  const quote = { messageId: 'kept', text: 'fine', preview: { author, body: 'fine' } };
  const { message } = cleared(
    entry({
      quotes: [
        { messageId: 'gone', text: 'secret', note: 'why?', preview: { author, body: 'secret' } },
        quote,
      ],
    }),
  );
  expect(Reflect.get(message, 'quotes')).toEqual([
    { messageId: 'gone', note: 'why?', preview: null },
    quote,
  ]);
});

it('clears the preview of a Bot post in another chat', () => {
  const notice = { botChannelPost: { channelId: 'c1', messageId: 'gone' } };
  expect(
    cleared(entry({ ...notice, botChannelPostPreview: 'secret' }, 'c2')).message
      .botChannelPostPreview,
  ).toBe('');
});

it('leaves replies to other messages and the same id in another chat alone', () => {
  const replyToPreview = { author, body: 'text' };
  for (const value of [
    entry({ replyTo: 'kept', replyToPreview }),
    entry({ replyTo: 'gone', replyToPreview }, 'c2'),
    entry({ replyTo: 'gone', replyToPreview: null }),
    entry({}),
  ])
    expect(cleared(value)).toBe(value);
});

it('blanks the purged message itself once', () => {
  const blank = withoutPurgedContent(
    { ...entry({ attachments: [{ name: 'a', mime: 'b', size: 1 }], sessionLinks: [] }) },
    () => true,
  );
  expect(blank.message).toMatchObject({ body: '', contentPurge: { actor: 'local-human' } });
  expect(blank.message.attachments).toBeUndefined();
  expect(withoutPurgedContent(blank, () => true)).toBe(blank);
});
