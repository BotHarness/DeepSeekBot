import { readTeamMode } from '@botharness/host-client/people';
import { useSyncExternalStore } from 'react';
import type { HostClient } from '@botharness/host-client/client';

type CreationPermissions = { botCreation: boolean; channelCreation: boolean };
type PermissionClient = Pick<HostClient, 'call' | 'getSnapshot'>;

const ownerCreation: CreationPermissions = { botCreation: true, channelCreation: true };
const noCreation: CreationPermissions = { botCreation: false, channelCreation: false };

// Account switches replace the client, even when the Host stays the same.
const creation = new WeakMap<PermissionClient, CreationPermissions>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function refreshMemberPermissions(client: PermissionClient): Promise<void> {
  const {
    viewer: { permissions },
  } = await readTeamMode(client);
  if (client.getSnapshot().connection.status !== 'connected') return;
  const previous = creation.get(client);
  const botCreation = permissions.includes('bots.createPrivate');
  const channelCreation = permissions.includes('channels.create');
  if (previous?.botCreation === botCreation && previous.channelCreation === channelCreation) return;
  creation.set(client, { botCreation, channelCreation });
  for (const listener of listeners) listener();
}

export function forgetMemberPermissions(client: PermissionClient): void {
  if (creation.delete(client)) for (const listener of listeners) listener();
}

export function useHostCreationPermissions(
  client: PermissionClient | undefined,
  isMember: boolean,
): CreationPermissions {
  return useSyncExternalStore(subscribe, () =>
    isMember ? ((client && creation.get(client)) ?? noCreation) : ownerCreation,
  );
}
