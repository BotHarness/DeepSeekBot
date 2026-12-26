import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { claimChatsTap } from '../src/ui/shell/open-conversation';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function chats() {
  let state = {} as never;
  let focused = true;
  return {
    screen: { isFocused: () => focused },
    navigation: { isReady: () => true, getRootState: () => state, dispatch: () => {} },
    render(next: { focused: boolean }) {
      state = {} as never;
      focused = next.focused;
    },
  };
}

it('refuses a second quick tap before the first chat has rendered', () => {
  const { screen, navigation } = chats();
  expect(claimChatsTap(screen, navigation)).toBe(true);
  vi.advanceTimersByTime(130);
  expect(claimChatsTap(screen, navigation)).toBe(false);
});

it('refuses taps while a chat covers Chats and accepts one right after Back', () => {
  const view = chats();
  expect(claimChatsTap(view.screen, view.navigation)).toBe(true);
  view.render({ focused: false });
  expect(claimChatsTap(view.screen, view.navigation)).toBe(false);
  view.render({ focused: true });
  expect(claimChatsTap(view.screen, view.navigation)).toBe(true);
});

it('accepts a later tap when the first one opened nothing', () => {
  const { screen, navigation } = chats();
  expect(claimChatsTap(screen, navigation)).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(claimChatsTap(screen, navigation)).toBe(true);
});
