import { expect, it } from 'vitest';

import { OWNER_HUMAN_CONTEXT } from '../src/humans/context.js';
import { createCore } from '../src/plugin.js';
import { createTempRoot } from './helpers.js';

it('appendMessage commits nothing when its last check refuses', async () => {
  const core = createCore({ dshHome: createTempRoot('bh-append-guard-') });
  core.registry.create({ slug: 'ada', displayName: 'Ada' });
  const { id } = core.channels.getOrCreateDm(OWNER_HUMAN_CONTEXT, 'ada', 'Ada')!;
  const append = (messageId: string, allowed: boolean) =>
    core.channels.appendMessage(
      OWNER_HUMAN_CONTEXT,
      id,
      {
        id: messageId,
        at: '2026-12-22T00:00:00.000Z',
        author: { kind: 'human' },
        body: messageId,
      },
      undefined,
      () => allowed,
    );
  expect(await append('refused', false)).toBeUndefined();
  expect(await append('accepted', true)).toMatchObject({ id: 'accepted' });
  expect(core.channels.readMessages(id).map((message) => message.id)).toEqual(['accepted']);
});
