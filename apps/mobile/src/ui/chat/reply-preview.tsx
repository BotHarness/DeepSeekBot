import { Pressable, View } from 'react-native';
import type { ReplyTarget } from '../../host/composer-draft';
import { space, radius } from '../design/tokens';
import { useDesignTheme } from '../design/theme';
import { Text } from '../primitives/text';
import { t } from '../strings';

export function ReplyPreview({ reply, onCancel }: { reply: ReplyTarget; onCancel(): void }) {
  const theme = useDesignTheme();
  return (
    <View
      testID="composer-reply-preview"
      style={{
        padding: space.x3,
        gap: space.x2,
        borderRadius: radius.md,
        backgroundColor: theme.color.surface,
      }}
    >
      <Text variant="meta" strong>
        {reply.name}
      </Text>
      <Text variant="meta" numberOfLines={2}>
        {reply.body}
      </Text>
      <Pressable
        testID="composer-cancel-reply"
        accessibilityRole="button"
        accessibilityLabel={t.cancelReply}
        onPress={onCancel}
        style={{ minHeight: theme.touch, justifyContent: 'center' }}
      >
        <Text tone="accent">{t.cancelReply}</Text>
      </Pressable>
    </View>
  );
}
