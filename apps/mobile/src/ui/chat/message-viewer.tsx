import { Modal, ScrollView, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ConversationMessage } from '../../host/conversation';
import { useDesignTheme } from '../design/theme';
import { space } from '../design/tokens';
import { MarkdownView } from '../markdown-view';
import { Text } from '../primitives/text';
import { HeaderIconButton } from '../shell/header-icon-button';
import { CloseIcon } from '../shell/icons';
import { useStrings } from '../strings';

export function MessageViewer({
  message,
  onClose,
}: {
  message: ConversationMessage | undefined;
  onClose(): void;
}) {
  const theme = useDesignTheme();
  const t = useStrings();
  const insets = useSafeAreaInsets();
  if (message === undefined) return null;
  return (
    <Modal visible presentationStyle="fullScreen" animationType="slide" onRequestClose={onClose}>
      <GestureHandlerRootView
        testID="message-fullscreen"
        onAccessibilityEscape={onClose}
        style={{
          flex: 1,
          backgroundColor: theme.color.base,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: space.x4,
            gap: space.x3,
          }}
        >
          <HeaderIconButton testID="message-fullscreen-close" label={t.close} onPress={onClose}>
            <CloseIcon color={theme.color.fg} size={theme.type.title.line} />
          </HeaderIconButton>
          <Text variant="title" style={{ flex: 1 }}>
            {t.viewFullMessage}
          </Text>
        </View>
        <ScrollView
          testID="message-fullscreen-content"
          contentContainerStyle={{ padding: space.x5 }}
        >
          {message.author === 'human' ? (
            <Text selectable>{message.body}</Text>
          ) : (
            <MarkdownView source={message.body} selectable />
          )}
        </ScrollView>
      </GestureHandlerRootView>
    </Modal>
  );
}
