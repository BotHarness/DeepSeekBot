import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { claimChatsTap, releaseChatsTap } from '../src/ui/shell/open-conversation';

const visible = { isFocused: () => true };
const covered = { isFocused: () => false };

beforeEach(() => {
  vi.useFakeTimers();
  releaseChatsTap();
});
afterEach(() => {
  vi.useRealTimers();
});

it('refuses a second quick tap while Chats still reports it is visible', () => {
  expect(claimChatsTap(visible)).toBe(true);
  vi.advanceTimersByTime(170);
  expect(claimChatsTap(visible)).toBe(false);
});

it('accepts a tap right after Back, once Chats was covered by the first chat', () => {
  expect(claimChatsTap(visible)).toBe(true);
  releaseChatsTap();
  expect(claimChatsTap(covered)).toBe(false);
  expect(claimChatsTap(visible)).toBe(true);
});

it('accepts a later tap when the first one opened nothing', () => {
  expect(claimChatsTap(visible)).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(claimChatsTap(visible)).toBe(true);
});
