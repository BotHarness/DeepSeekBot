import { ScrollView, View } from 'react-native';
import { useDesignTheme } from '../design/theme';
import { radius, space } from '../design/tokens';
import { Text } from '../primitives/text';
import { t } from '../strings';

export function MemberProfile({
  loading,
  name,
  channel,
}: {
  loading: boolean;
  name: string | undefined;
  channel: string | undefined;
}) {
  const theme = useDesignTheme();
  return (
    <ScrollView
      testID="member-profile"
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: theme.color.surface }}
      contentContainerStyle={{ padding: space.x6, gap: space.x4 }}
    >
      {loading ? (
        <Text accessibilityLiveRegion="polite" tone="muted">
          {t.loading}
        </Text>
      ) : name === undefined ? (
        <Text tone="muted">{t.mentionUnavailable}</Text>
      ) : (
        <>
          <View
            style={{
              borderRadius: radius.round,
              backgroundColor: theme.color.base,
              padding: space.x5,
              alignSelf: 'flex-start',
            }}
          >
            <Text variant="title" strong>
              {Array.from(name)[0] ?? ''}
            </Text>
          </View>
          <Text variant="title" strong>
            {name}
          </Text>
          <Text tone="muted">{channel}</Text>
          <Text>{t.human}</Text>
        </>
      )}
    </ScrollView>
  );
}
