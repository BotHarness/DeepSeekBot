import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import {
  KeyboardProvider,
  KeyboardStickyView,
  useKeyboardState,
} from 'react-native-keyboard-controller';

import type { KeyboardChatFrameProps } from './keyboard-frame';

export function useListBottomSafeArea(): number {
  return 0;
}

export function KeyboardRoot({ children }: { children: ReactNode }) {
  return (
    <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
      {children}
    </KeyboardProvider>
  );
}

export function KeyboardChatFrame({
  children,
  composer,
  background,
  backgroundColor,
  onMount,
  onComposerLayout,
  composerTopLimit,
}: KeyboardChatFrameProps) {
  const [height, setHeight] = useState(0);
  const keyboard = useKeyboardState((state) =>
    composerTopLimit !== undefined && state.isVisible ? state.height : 0,
  );
  const maxHeight =
    composerTopLimit === undefined || height === 0
      ? undefined
      : Math.max(0, height - keyboard - composerTopLimit);
  return (
    <View
      ref={onMount}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={{ flex: 1, backgroundColor }}
    >
      {background}
      <View style={{ flex: 1 }}>{children}</View>
      <KeyboardStickyView
        onLayout={onComposerLayout}
        // The composer can shrink its suggestions while preserving the field and controls.
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight }}
      >
        {composer}
      </KeyboardStickyView>
    </View>
  );
}
