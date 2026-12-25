import { expect, it } from 'vitest';
import { createActions } from '../src/client/actions.js';
import { createStore } from '../src/client/store.js';
import type { BridgeCall } from '../src/client/bridge.js';
import { humanName } from '../src/client/actor-names.js';
it('updates only the source Channel and preserves the current conversation when a nickname saves', async () => {
  const source = {
    id: 'group-a',
    type: 'group' as const,
    name: 'A',
    members: ['ada'],
    createdAt: '',
    updatedAt: '',
    humanNickname: null,
    humanMembers: [{ humanId: 'local-human', displayName: 'Little Bear' }],
  };
  const other = {
    ...source,
    id: 'dm-ada',
    type: 'dm' as const,
    name: 'Ada',
    botSlug: 'ada',
    humanNickname: 'Captain',
    humanMembers: [{ humanId: 'local-human', displayName: 'Captain' }],
  };
  const clientStore = createStore();
  clientStore.upsertChannel(source);
  clientStore.upsertChannel(other);
  clientStore.setConversation({ channel: other });
  const call: BridgeCall = async (endpoint, payload) => {
    expect(endpoint).toBe('channelHumanNameSet');
    expect(payload).toEqual({ channelId: source.id, nickname: 'Professor' });
    return {
      ok: true,
      value: {
        channel: {
          ...source,
          humanNickname: 'Professor',
          humanMembers: [{ humanId: 'local-human', displayName: 'Professor' }],
        },
      },
    };
  };
  expect(await createActions(call, clientStore).setHumanNickname(source.id, 'Professor')).toBe(
    true,
  );
  expect(clientStore.getSnapshot().channels.find((c) => c.id === source.id)?.humanNickname).toBe(
    'Professor',
  );
  expect(clientStore.getSnapshot().conversation.channel?.humanMembers?.[0]?.displayName).toBe(
    'Captain',
  );
});

const t = ((key: string) =>
  ({
    'channelActivity.human': '你',
    'team.members.owner': 'Owner',
    'team.deletedMember': 'Deleted member',
  })[key] ?? key) as never;
const members = [
  { humanId: 'local-human', displayName: 'Professor' },
  { humanId: 'mia', displayName: 'Mia in this group' },
];

it('names a Human by their current Group nickname, falling back to the stored name', () => {
  const name = (human: Parameters<typeof humanName>[0]) =>
    humanName(human, members, 'local-human', t);
  expect(name({ humanId: 'mia', displayName: 'Mia' })).toBe('Mia in this group');
  expect(name({})).toBe('Professor');
  expect(name({ humanId: 'leo', displayName: 'Leo' })).toBe('Leo');
  expect(name({ humanId: 'mia', deleted: true })).toBe('Deleted member');
});

it.each([
  ['with a roster', [{ humanId: 'local-human', displayName: 'Human' }]],
  ['with an empty roster', []],
  ['without a roster', undefined],
])('calls the unnamed owner "you" only for the owner, %s', (_, roster) => {
  for (const human of [{}, { displayName: 'Human' }, { humanId: 'local-human' }]) {
    expect(humanName(human, roster, 'local-human', t)).toBe('你');
    expect(humanName(human, roster, 'mia', t)).toBe('Owner');
  }
});

it('keeps the stored name of another member called Human', () => {
  const alice = { humanId: 'alice', displayName: 'Human' };
  expect(humanName(alice, undefined, 'local-human', t)).toBe('Human');
  expect(humanName(alice, [alice], 'local-human', t)).toBe('Human');
});
