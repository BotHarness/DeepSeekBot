import { Gesture, GestureDetector } from 'react-native-gesture-handler';

import { doubleTap, motion, space } from '../design/tokens';
import type { MessageGestureProps } from './message-gesture';

export function MessageGesture({ children, onHold, onDoubleTap }: MessageGestureProps) {
  const hold = Gesture.LongPress()
    .enabled(onHold !== undefined)
    .minDuration(motion.lift)
    .maxDistance(space.x3)
    .runOnJS(true)
    .onStart(() => onHold?.());
  const react = Gesture.Tap()
    .enabled(onDoubleTap !== undefined)
    .numberOfTaps(2)
    .maxDelay(doubleTap.window)
    .maxDistance(space.x3)
    .runOnJS(true)
    .onEnd((_event, success) => {
      if (success) onDoubleTap?.();
    });
  return <GestureDetector gesture={Gesture.Exclusive(hold, react)}>{children}</GestureDetector>;
}
