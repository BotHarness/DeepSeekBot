import { useLocalSearchParams } from 'expo-router';
import { useHostSession, useHostSnapshot } from '../src/host/host-session';
import { MemberProfile } from '../src/ui/chat/member-profile';

export default function MemberProfileScreen() {
  const { channelId, humanId } = useLocalSearchParams<{ channelId: string; humanId: string }>();
  const { client } = useHostSession();
  const roster = useHostSnapshot(client).roster;
  const channel = roster?.channels.find((entry) => entry.id === channelId);
  const member = channel?.humanMembers?.find((entry) => entry.humanId === humanId);
  return (
    <MemberProfile
      loading={roster === undefined}
      name={member?.displayName}
      channel={channel?.name}
    />
  );
}
