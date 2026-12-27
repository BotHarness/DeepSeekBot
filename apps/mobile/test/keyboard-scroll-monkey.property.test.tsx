// @vitest-environment jsdom
import fc from 'fast-check';
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

type Move = { height: number; target: number; duration: number; progress: number };
type Keyboard = { onStart(e: Move): void; onMove(e: Move): void; onEnd(e: Move): void };

const HEADER = 116;
const TAB_BAR = 83;
const SCREEN = 800;
const KEYBOARD = 320;

const list = vi.hoisted(() => ({
  keyboard: undefined as Keyboard | undefined,
  onScroll: undefined as ((event: object) => void) | undefined,
  offset: 0,
  content: 0,
  padding: 0,
}));

const report = () =>
  list.onScroll?.({
    contentOffset: { x: 0, y: list.offset },
    layoutMeasurement: { width: 400, height: SCREEN },
    contentSize: { width: 400, height: list.content },
  });

vi.mock('react-native', () => import('./react-native-shim'));
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  const useSharedValue = <T,>(initial: T) => useRef({ value: initial }).current;
  return {
    default: { ScrollView: 'div', View: 'div' },
    clamp: (value: number, low: number, high: number) => Math.min(Math.max(value, low), high),
    interpolate: (x: number, [a, b]: [number, number], [c, d]: [number, number]) =>
      a === b ? c : c + ((x - a) / (b - a)) * (d - c),
    runOnUI: (work: () => void) => work,
    scrollTo: (_ref: unknown, _x: number, y: number) => {
      const lowest = Math.max(list.content - SCREEN + list.padding, 0);
      list.offset = Math.min(Math.max(y, 0), lowest);
      report();
    },
    useAnimatedRef: () => useRef(null),
    useEvent: (handler: (event: object) => void) => handler,
    useSharedValue,
  };
});
vi.mock('../node_modules/react-native-keyboard-controller/src/bindings', () => ({
  KeyboardControllerNative: { viewPositionInWindow: async () => ({ y: 0 }) },
}));
vi.mock('../node_modules/react-native-keyboard-controller/src/hooks', () => ({
  useFocusedInputHandler: () => {},
  useReanimatedFocusedInput: () => ({ input: { value: null }, update: async () => {} }),
  useWindowDimensions: () => ({ width: 400, height: SCREEN }),
}));
vi.mock('../node_modules/react-native-keyboard-controller/src/internal', () => ({
  useEventHandlerRegistration: () => (handler: (event: object) => void) => {
    list.onScroll = handler;
    return () => {};
  },
}));
vi.mock('../node_modules/react-native-keyboard-controller/src/reanimated', () => ({
  useAnimatedReaction: () => {},
  useAnimatedStyle: () => ({}),
  useDerivedValue: (read: () => number) => ({
    get value() {
      return read();
    },
  }),
}));
vi.mock('../node_modules/react-native-keyboard-controller/src/utils/findNodeHandle', () => ({
  findNodeHandle: () => 1,
}));
vi.mock(
  '../node_modules/react-native-keyboard-controller/src/components/KeyboardAwareScrollView/useSmoothKeyboardHandler',
  () => ({
    useSmoothKeyboardHandler: (handler: Keyboard) => {
      list.keyboard = handler;
    },
  }),
);
vi.mock(
  '../node_modules/react-native-keyboard-controller/src/components/ScrollViewWithBottomPadding',
  () => ({ default: () => null }),
);

const { default: KeyboardAwareScrollView } = await vi.importActual<{ default: ComponentType }>(
  '../node_modules/react-native-keyboard-controller/src/components/KeyboardAwareScrollView',
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const at = (height: number): Move => ({
  height,
  target: -1,
  duration: 250,
  progress: height / KEYBOARD,
});
const last = (keyboard: number) => Math.max(list.content - SCREEN + TAB_BAR + keyboard, -HEADER);

async function open(content: number) {
  Object.assign(list, { offset: -HEADER, content, padding: 0 });
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<KeyboardAwareScrollView />));
  report();
  return { close: () => act(() => root.unmount()) };
}

function show() {
  list.padding = KEYBOARD;
  list.keyboard!.onStart(at(KEYBOARD));
  list.keyboard!.onMove(at(KEYBOARD / 2));
  list.keyboard!.onMove(at(KEYBOARD));
  list.keyboard!.onEnd(at(KEYBOARD));
}

function hide() {
  list.keyboard!.onStart(at(0));
  list.keyboard!.onMove(at(KEYBOARD / 2));
  list.keyboard!.onMove(at(0));
  list.keyboard!.onEnd(at(0));
  list.padding = 0;
}

it.each([
  ['a short list at its top', 400, -HEADER],
  ['a long list at its top', 3000, -HEADER],
  ['a long list at its end', 3000, 3000 - SCREEN + TAB_BAR],
])('keeps %s in place when the app returns', async (_name, content, offset) => {
  const { close } = await open(content);
  list.offset = offset;
  report();
  hide();
  expect(list.offset).toBe(offset);
  close();
});

it('takes back the space of a keyboard that closes at the end of the list', async () => {
  const { close } = await open(3000);
  show();
  list.offset = last(KEYBOARD);
  report();
  hide();
  expect(list.offset).toBe(3000 - SCREEN);
  close();
});

const LONG = 1600;
const step = fc.oneof(
  fc.record({ do: fc.constantFrom('show', 'hide', 'return') }),
  fc.record({ do: fc.constant('drag' as const), to: fc.constantFrom(0, 0.4, 0.8, 1) }),
  fc.record({ do: fc.constant('load' as const), content: fc.constantFrom(300, LONG, 3000) }),
);

it('never moves a list that no keyboard covered, whatever order events come in', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(300, LONG, 3000),
      fc.array(step, { maxLength: 40 }),
      async (content, steps) => {
        const { close } = await open(content);
        let shown = false;
        for (const next of steps) {
          const before = list.offset;
          if (next.do === 'return') {
            if (shown) continue;
            hide();
            expect(list.offset).toBe(before);
          } else if (next.do === 'show') {
            if (!shown) show();
            shown = true;
            expect(list.offset).toBe(before);
          } else if (next.do === 'hide') {
            if (!shown) continue;
            hide();
            shown = false;
            if (before === -HEADER) expect(list.offset).toBe(before);
            expect(list.offset).toBeLessThanOrEqual(last(0));
          } else if ('content' in next) {
            if (list.offset === -HEADER) list.content = next.content;
          } else if ('to' in next && list.content > SCREEN) {
            const end = last(shown ? KEYBOARD : 0);
            list.offset = -HEADER + (end + HEADER) * next.to;
            report();
          }
        }
        close();
      },
    ),
    { numRuns: 300 },
  );
});
