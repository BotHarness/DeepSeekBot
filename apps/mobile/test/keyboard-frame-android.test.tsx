// @vitest-environment jsdom
import { act, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => ({ height: 792, keyboardHeight: 464 }));

vi.mock('react-native', () => ({
  View: ({
    children,
    onLayout,
  }: {
    children: ReactNode;
    onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
  }) => {
    useLayoutEffect(() => {
      onLayout?.({
        nativeEvent: { layout: { height: viewport.height } },
      });
    }, []);
    return <div>{children}</div>;
  },
}));

vi.mock('react-native-keyboard-controller', () => ({
  useKeyboardState: (pick: (state: { isVisible: boolean; height: number }) => number) =>
    useRef(pick).current({
      isVisible: viewport.keyboardHeight > 0,
      height: viewport.keyboardHeight,
    }),
  KeyboardStickyView: ({
    children,
    style,
  }: {
    children: ReactNode;
    style: { maxHeight?: number };
  }) => (
    <div data-testid="android-composer" style={style}>
      {children}
    </div>
  ),
}));

import { KeyboardChatFrame } from '../src/ui/primitives/keyboard-frame.android';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('reserves the measured chat header above the slash menu with the keyboard open', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  const render = (limit?: number) =>
    act(() =>
      root.render(
        <KeyboardChatFrame
          backgroundColor="transparent"
          composer={<div />}
          onMount={() => {}}
          onComposerLayout={() => {}}
          {...(limit === undefined ? {} : { composerTopLimit: limit })}
        >
          <div />
        </KeyboardChatFrame>,
      ),
    );
  try {
    await render();
    const composer = node.querySelector<HTMLElement>('[data-testid="android-composer"]');
    expect(composer?.style.maxHeight).toBe('');
    await render(148);
    expect(composer?.style.maxHeight).toBe('180px');
    await render(180);
    expect(composer?.style.maxHeight).toBe('148px');
    await render();
    expect(composer?.style.maxHeight).toBe('');
  } finally {
    act(() => root.unmount());
  }
});
