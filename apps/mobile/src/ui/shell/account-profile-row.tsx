import type { HostClient } from '@botharness/host-client/client';
import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';

import { useAccountProfile } from '../../account/native-account-profile';
import { followHumanIdentity, useHumanIdentity } from '../../host/human-profile';
import { useAppActive } from '../app-active';
import { SHEET_GROUP } from '../chat/sheet';
import { useDesignTheme } from '../design/theme';
import { space } from '../design/tokens';
import { SettingsRow, SettingsSection } from '../primitives/settings-row';
import { useStrings } from '../strings';
import { AccountAvatar } from './account-avatar';

export interface ChatIdentity {
  name: string | undefined;
  avatar: string | undefined;
}

export function SettingsAccountProfileRow({
  client,
  onPress,
}: {
  client: HostClient | undefined;
  onPress(): void;
}) {
  const active = useAppActive();
  useFocusEffect(
    useCallback(() => {
      if (active && client !== undefined) return followHumanIdentity(client);
    }, [active, client]),
  );
  const { identity, avatar } = useHumanIdentity(client);
  return <AccountProfileRow chat={{ name: identity?.displayName, avatar }} onPress={onPress} />;
}

export function AccountProfileRow({
  onPress,
  chat,
}: {
  onPress(): void;
  chat?: ChatIdentity | undefined;
}) {
  const t = useStrings();
  const theme = useDesignTheme();
  const state = useAccountProfile();
  const profile = state.status === 'ready' ? state.profile : null;
  const email = state.status === 'ready' ? state.email : undefined;
  const signedOut = state.status === 'signed-out';
  const named = chat?.name;
  const title =
    named ??
    (signedOut
      ? t.accountProfile.signIn
      : (profile?.name ??
        (state.status === 'ready' ? t.accountProfile.setUp : t.accountProfile.title)));
  const detail = signedOut
    ? named === undefined
      ? t.accountProfile.signInHint
      : t.accountProfile.tobsSignedOut
    : email;
  return (
    <SettingsSection on={SHEET_GROUP}>
      <SettingsRow
        on={SHEET_GROUP}
        testID="settings-account-profile"
        title={title}
        detail={detail}
        leading={
          <AccountAvatar
            uri={chat?.avatar ?? profile?.avatar}
            name={named ?? profile?.name ?? email}
            size={theme.touch + space.x2}
          />
        }
        disclosure
        onPress={onPress}
      />
    </SettingsSection>
  );
}
