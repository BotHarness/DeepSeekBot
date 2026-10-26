import type { ScrollViewProps } from 'react-native';
import { InterceptingGestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
  withDecay,
} from 'react-native-reanimated';

import { space } from './design/tokens';

export function MarkdownTableScroll(props: ScrollViewProps) {
  const ref = useAnimatedRef<Animated.ScrollView>();
  const target = useSharedValue(0);
  const offset = useSharedValue(0);
  const origin = useSharedValue(0);
  const viewport = useSharedValue(0);
  const content = useSharedValue(0);
  const pan = usePanGesture({
    activeOffsetX: [-space.x3, space.x3],
    failOffsetY: [-space.x3, space.x3],
    onBegin: () => {
      'worklet';
      cancelAnimation(target);
      origin.value = offset.value;
    },
    onUpdate: (event) => {
      'worklet';
      target.value = Math.max(
        0,
        Math.min(content.value - viewport.value, origin.value - event.translationX),
      );
    },
    onDeactivate: (event) => {
      'worklet';
      if (!event.canceled)
        target.value = withDecay({
          velocity: -event.velocityX,
          clamp: [0, Math.max(0, content.value - viewport.value)],
        });
    },
  });
  useAnimatedReaction(
    () => target.value,
    (value) => {
      scrollTo(ref, value, 0, false);
    },
  );
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      offset.value = event.contentOffset.x;
    },
  });
  return (
    <InterceptingGestureDetector gesture={pan}>
      <Animated.ScrollView
        {...props}
        ref={ref}
        onScroll={onScroll}
        onLayout={(event) => {
          viewport.value = event.nativeEvent.layout.width;
          props.onLayout?.(event);
        }}
        onContentSizeChange={(width, height) => {
          content.value = width;
          props.onContentSizeChange?.(width, height);
        }}
      />
    </InterceptingGestureDetector>
  );
}
