// @vitest-environment jsdom
import fc from 'fast-check';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { LATEST_SLOP } from '../src/ui/chat/follow-latest';
import { firstRowTop } from '../src/ui/chat/short-chat';
import {
  flushFrames,
  layout,
  LAYOUT,
  message,
  mount,
  resetFrames,
} from './follow-latest-gestures-fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KEYBOARD = 300;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function chat(rowsHeight: number, early = false) {
  resetFrames();
  let height = rowsHeight;
  let inset = 0;
  let offset = 0;
  let momentum = false;
  let rows = [message('m0', 'bot'), message('m1', 'human')];
  const content = () => Math.max(LAYOUT, height);
  const latest = () => content() + inset - LAYOUT;
  const emptyAbove = () => Math.max(0, LAYOUT - height);
  const clamp = (value: number) => Math.min(latest(), Math.max(0, value));
  const view = mount(rows, 0, false, true, false, true, emptyAbove);
  const scrollEvent = (velocity = 0) =>
    ({
      nativeEvent: {
        contentOffset: { y: offset },
        contentSize: { height: content() },
        layoutMeasurement: { height: LAYOUT },
        velocity: { y: velocity },
      },
    }) as NativeSyntheticEvent<NativeScrollEvent>;
  const move = (value: number) => {
    offset = clamp(value);
    view.current.listProps.onScroll(scrollEvent());
  };
  view.scrollToOffset.mockImplementation((target: { offset: number }) => move(target.offset));
  const measure = () => view.current.listProps.onContentSizeChange(0, content());
  act(() => view.current.listProps.onLayout(layout(LAYOUT)));
  act(measure);
  const wait = () => {
    for (let round = 0; round < 8; round += 1) {
      flushFrames();
      act(() => {
        vi.advanceTimersByTime(1200);
      });
    }
  };
  wait();
  return {
    view,
    wait,
    offset: () => offset,
    latest,
    lowest: () => Math.min(latest(), emptyAbove()),
    short: () => height <= LAYOUT,
    grab: () => act(() => view.current.listProps.onScrollBeginDrag()),
    drag: (share: number) => act(() => move(share * latest())),
    release: (velocity: number) =>
      act(() => {
        momentum = velocity !== 0;
        view.current.listProps.onScrollEndDrag(scrollEvent(velocity));
        if (momentum) view.current.listProps.onMomentumScrollBegin();
      }),
    glide: (share: number) =>
      act(() => {
        if (!momentum) return;
        momentum = false;
        move(share * latest());
        view.current.listProps.onMomentumScrollEnd(scrollEvent());
      }),
    keyboardMoves: () =>
      act(() => {
        const atEnd = offset >= latest() - 1 && !view.current.away;
        view.current.keyboard.onStart();
        inset = inset === 0 ? KEYBOARD : 0;
        if (early) view.current.keyboard.onInsetChange({ bottom: inset });
        move(atEnd ? latest() : offset);
      }),
    keyboardRests: () =>
      act(() => {
        view.current.keyboard.onInsetChange({ bottom: inset });
        view.current.keyboard.onEnd();
      }),
    receive: (more: number) => {
      const empty = emptyAbove();
      height += more;
      rows = [...rows, message(`m${rows.length}`, 'bot')];
      view.rerender(rows);
      act(() => {
        measure();
        move(view.current.away ? offset - Math.min(empty, more) : latest());
      });
    },
  };
}

const share = fc.double({ min: 0, max: 1, noNaN: true });
const step = fc.oneof(
  fc.record({ do: fc.constant('drag' as const), to: share }),
  fc.record({
    do: fc.constant('release' as const),
    velocity: fc.constantFrom(0, 1),
  }),
  fc.record({ do: fc.constant('receive' as const), height: fc.integer({ min: 20, max: 300 }) }),
  fc.record({ do: fc.constant('grab' as const) }),
  fc.record({ do: fc.constant('keyboard' as const) }),
  fc.record({ do: fc.constant('glide' as const), to: share }),
);

describe('a chat shorter than the screen', () => {
  it('never rests behind the keyboard, whatever the order of fingers, rows and keyboard (#6437)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 40, max: 1500 }),
        fc.boolean(),
        fc.array(step, { maxLength: 30 }),
        (height, early, steps) => {
          const subject = chat(height, early);
          let held = false;
          let moving = false;
          let gliding = false;
          for (const next of steps) {
            if (next.do === 'grab') {
              if (!held) subject.grab();
              held = true;
              gliding = false;
            } else if (next.do === 'drag') {
              if (held) subject.drag(next.to);
            } else if (next.do === 'release') {
              if (held) {
                subject.release(next.velocity);
                gliding = next.velocity !== 0;
              }
              held = false;
            } else if (next.do === 'glide') {
              if (gliding) subject.glide(next.to);
              gliding = false;
            } else if (next.do === 'keyboard') {
              if (moving) subject.keyboardRests();
              else subject.keyboardMoves();
              moving = !moving;
            } else subject.receive(next.height);
          }
          if (held) subject.release(0);
          if (gliding) subject.glide(0);
          if (moving) subject.keyboardRests();
          subject.wait();
          if (subject.short()) {
            expect(subject.offset()).toBeGreaterThanOrEqual(subject.lowest() - 1);
            if (subject.latest() - subject.lowest() <= 1)
              expect(subject.view.current.away).toBe(false);
          }
          if (!subject.view.current.away) expect(subject.offset()).toBeCloseTo(subject.latest(), 0);
          subject.view.unmount();
        },
      ),
      {
        numRuns: 400,
        examples: [
          [
            200,
            false,
            [{ do: 'keyboard' }, { do: 'keyboard' }, { do: 'grab' }, { do: 'drag', to: 0 }],
          ],
          [
            700,
            true,
            [
              { do: 'keyboard' },
              { do: 'grab' },
              { do: 'drag', to: 0 },
              { do: 'release', velocity: 0 },
            ],
          ],
        ],
      },
    );
  });

  it('stops at its first row when the rows do not fit above the keyboard', () => {
    const subject = chat(700);
    subject.keyboardMoves();
    subject.keyboardRests();
    subject.grab();
    subject.drag(0);
    subject.release(0);
    expect(subject.offset()).toBe(100);
    expect(subject.latest()).toBe(KEYBOARD);
    expect(subject.view.current.away).toBe(true);
  });

  it('leaves a long chat where the person put it', () => {
    fc.assert(
      fc.property(fc.integer({ min: LAYOUT + 100, max: 3000 }), share, (height, to) => {
        const subject = chat(height);
        subject.keyboardMoves();
        subject.keyboardRests();
        subject.grab();
        subject.drag(to);
        const put = subject.offset();
        subject.release(0);
        subject.wait();
        expect(subject.offset()).toBe(
          subject.latest() - put <= LATEST_SLOP ? subject.latest() : put,
        );
        subject.view.unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('reads where the first row is from the list', () => {
    const scroll = { getInnerViewRef: () => ({ firstElementChild: { offsetTop: 340 } }) };
    expect(firstRowTop({ current: { getNativeScrollRef: () => scroll } })).toBe(340);
    expect(firstRowTop({ current: null })).toBeUndefined();
  });
});
