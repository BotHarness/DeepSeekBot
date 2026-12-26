// @vitest-environment jsdom
import fc from 'fast-check';
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({
  options: undefined as Record<string, unknown> | undefined,
  leave: undefined as (() => void) | undefined,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', () => import('./react-native-shim'));
vi.mock('expo-router', () => ({
  useFocusEffect: (work: () => () => void) =>
    useLayoutEffect(() => {
      captured.leave = work();
    }, [work]),
  Stack: {
    Screen: ({ options }: { options: Record<string, unknown> }) => {
      captured.options = options;
      return null;
    },
  },
}));

import { claimChatsTap } from '../src/ui/shell/open-conversation';
import { TabNativeHeader } from '../src/ui/shell/tab-native-header';
import { channelNavigationHarness } from './channel-navigation-harness';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

type SearchBar = {
  onChangeText(event: { nativeEvent: { text: string } }): void;
  onFocus(): void;
  onBlur(): void;
  onCancelButtonPress(): void;
};
const TRANSITION_MS = 500;
const step = fc.oneof(
  fc.record({ do: fc.constant('type' as const), text: fc.constantFrom('', 'a', 'ada') }),
  fc.record({ do: fc.constant('wait' as const), ms: fc.integer({ min: 0, max: 1500 }) }),
  fc.record({
    do: fc.constantFrom('search', 'close keyboard', 'cancel', 'tap', 'tap', 'back'),
  }),
);

it('opens one chat at a time and never hides chats without a search field', () => {
  fc.assert(
    fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
      const { navigation } = channelNavigationHarness();
      const root = createRoot(document.createElement('div'));
      let filter = '';
      let keyboard = false;
      let opened = 0;
      let arrivesAt: number | undefined;
      const render = () =>
        act(() =>
          root.render(
            <TabNativeHeader
              title="Chats"
              leading={createElement('span')}
              search={{
                placeholder: 'Search',
                label: 'Search',
                value: filter,
                onChange: (text) => {
                  filter = text;
                },
                onCancel: () => {
                  filter = '';
                },
              }}
            />,
          ),
        );
      const field = () => captured.options!['headerSearchBarOptions'] as SearchBar | undefined;
      const blur = () => {
        if (keyboard) act(() => field()?.onBlur());
        keyboard = false;
      };
      const settle = (ms: number) => {
        act(() => {
          vi.advanceTimersByTime(ms);
        });
        if (arrivesAt === undefined || performance.now() < arrivesAt) return;
        arrivesAt = undefined;
        act(() => captured.leave!());
        expect(filter).toBe('');
      };
      render();
      for (const next of steps) {
        const onChats = opened === 0;
        if (next.do === 'wait') settle(next.ms);
        else if (next.do === 'tap') {
          if (!onChats && arrivesAt === undefined) continue;
          const claimed = claimChatsTap({ isFocused: () => true }, navigation);
          if (!claimed) continue;
          opened += 1;
          blur();
          arrivesAt = performance.now() + TRANSITION_MS;
        } else if (next.do === 'back') {
          if (onChats || arrivesAt !== undefined) continue;
          opened = 0;
        } else if (!onChats) continue;
        else if (next.do === 'search') {
          const items = (
            captured.options!['unstable_headerRightItems'] as () => { onPress(): void }[]
          )();
          if (items.length === 0) continue;
          act(() => items[0]!.onPress());
          act(() => field()!.onFocus());
          keyboard = true;
        } else if (next.do === 'type') {
          if (keyboard) act(() => field()!.onChangeText({ nativeEvent: { text: next.text } }));
        } else if (next.do === 'close keyboard') blur();
        else if (field()) {
          const closing = field()!;
          blur();
          act(() => {
            closing.onCancelButtonPress();
            closing.onChangeText({ nativeEvent: { text: '' } });
          });
          expect(filter).toBe('');
          render();
          expect(field()).toBeUndefined();
        }
        render();
        expect(opened).toBeLessThanOrEqual(1);
        if (opened === 0 && filter !== '') expect(field()).toBeDefined();
      }
      act(() => root.unmount());
    }),
    { numRuns: 300 },
  );
});
