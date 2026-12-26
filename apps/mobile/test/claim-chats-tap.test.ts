import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { chatsTapWindowMs, claimChatsTap } from '../src/ui/shell/open-conversation';
import { channelNavigationHarness } from './channel-navigation-harness';

const visible = { isFocused: () => true };
const covered = { isFocused: () => false };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('refuses a second quick tap even after the first chat opened, while Chats still reports it is visible', () => {
  const history = channelNavigationHarness();
  expect(claimChatsTap(visible, history.navigation)).toBe(true);
  history.push('channel/[id]', { id: 'c1', hostId: 'h1' });
  vi.advanceTimersByTime(180);
  expect(claimChatsTap(visible, history.navigation)).toBe(false);
});

it('accepts the next tap once the quick-tap window has passed', () => {
  const { navigation } = channelNavigationHarness();
  expect(claimChatsTap(visible, navigation)).toBe(true);
  vi.advanceTimersByTime(chatsTapWindowMs);
  expect(claimChatsTap(visible, navigation)).toBe(true);
});

it('refuses a tap while a chat covers Chats, without holding back the next one', () => {
  const { navigation } = channelNavigationHarness();
  expect(claimChatsTap(covered, navigation)).toBe(false);
  expect(claimChatsTap(visible, navigation)).toBe(true);
});
