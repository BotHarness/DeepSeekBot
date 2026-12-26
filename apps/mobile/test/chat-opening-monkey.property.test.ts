// @vitest-environment jsdom
import fc from 'fast-check';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  event,
  flushFrames,
  frames,
  layout,
  LAYOUT,
  message,
  mount,
  resetFrames,
} from './follow-latest-gestures-fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const step = fc.oneof(
  fc.record({ do: fc.constant('measure' as const), content: fc.integer({ min: 1, max: 2000 }) }),
  fc.record({
    do: fc.constantFrom('frame', 'layout', 'deliver', 'receive', 'send', 'keyboard', 'wait'),
  }),
);

it('lets the list draw every row, whatever happens while a chat opens', () => {
  fc.assert(
    fc.property(
      fc.array(step, { maxLength: 40 }),
      fc.boolean(),
      fc.boolean(),
      (steps, animate, native) => {
        resetFrames();
        let rows = [message('m0', 'bot'), message('m1', 'human')];
        const view = mount(rows, 0, false, animate, false, native);
        let content = 0;
        let offset = 0;
        let typing = false;
        let reported = 0;
        const moves: number[] = [];
        view.scrollToOffset.mockImplementation((target: { offset: number }) => {
          if (target.offset === offset) return;
          offset = target.offset;
          moves.push(offset);
        });
        const deliver = () => {
          for (const y of moves.splice(0)) {
            reported += 1;
            act(() => view.current.listProps.onScroll(event(content - LAYOUT - y, 0, content)));
          }
        };
        const add = (author: 'bot' | 'human') => {
          rows = [...rows, message(`m${rows.length}`, author)];
          view.rerender(rows);
        };
        const measure = (height: number) => {
          content = height;
          act(() => view.current.listProps.onContentSizeChange(0, height));
        };
        const keyboard = () => {
          typing = !typing;
          act(() => {
            if (typing) view.current.keyboard.onStart();
            else view.current.keyboard.onEnd();
          });
        };
        for (const next of steps) {
          if (next.do === 'measure') measure(next.content);
          else if (next.do === 'frame') act(() => frames.shift()?.());
          else if (next.do === 'layout') act(() => view.current.listProps.onLayout(layout(LAYOUT)));
          else if (next.do === 'deliver') deliver();
          else if (next.do === 'receive') add('bot');
          else if (next.do === 'send') {
            act(() => void view.current.send());
            add('human');
          } else if (next.do === 'keyboard') keyboard();
          else
            act(() => {
              vi.advanceTimersByTime(300);
            });
        }
        act(() => view.current.listProps.onLayout(layout(LAYOUT)));
        if (content === 0) measure(LAYOUT / 2);
        if (typing) keyboard();
        for (let round = 0; round < 8; round += 1) {
          flushFrames();
          deliver();
          act(() => {
            vi.advanceTimersByTime(1200);
          });
        }
        expect(reported).toBeGreaterThan(0);
        expect(view.current.ready).toBe(true);
        view.unmount();
      },
    ),
    { numRuns: 300 },
  );
});
