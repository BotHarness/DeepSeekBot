import type { ReactElement } from 'react';

export type MessageGestureProps = {
  children: ReactElement;
  onHold?: (() => void) | undefined;
  onDoubleTap?: (() => void) | undefined;
};

export function MessageGesture({ children }: MessageGestureProps) {
  return children;
}
