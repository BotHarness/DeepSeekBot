import { expect, it } from 'vitest';
import { messageMenuActions, runAction } from '../src/ui/chat/message-sheet';
import type { ConversationMessage } from '../src/host/conversation';

it('offers reply for a completed attachment and invokes the selected message, excluding ineligible targets', () => {
  const message: ConversationMessage = {
    id: 'file',
    at: '',
    author: 'human',
    body: '',
    revision: 1,
    attachments: [{ key: 'f', kind: 'file', name: 'plan.pdf', local: false }],
    delivery: 'committed',
  };
  const action = messageMenuActions(message, undefined, true).find((item) => item.key === 'reply');
  expect(action).toBeDefined();
  let replied: ConversationMessage | undefined;
  if (action)
    runAction(action, message, {
      onCopy() {},
      onShareText() {},
      onOpen() {},
      onReply: (target) => {
        replied = target;
      },
    });
  expect(replied).toBe(message);
  expect(messageMenuActions({ ...message, delivery: 'pending' }, undefined, true)).toEqual([]);
  expect(messageMenuActions({ ...message, author: 'system' }, undefined, true)).toEqual([]);
  expect(messageMenuActions(message, undefined, false)).toEqual([]);
});
