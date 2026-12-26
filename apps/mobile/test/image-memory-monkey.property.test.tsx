// @vitest-environment jsdom
import fc from 'fast-check';
import { act, useLayoutEffect, type ReactNode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const { kept, arriving } = vi.hoisted(() => ({
  kept: new Set<string>(),
  arriving: [] as (() => void)[],
}));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('react-native', async () => ({
  ...(await import('./react-native-shim')),
  Modal: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null,
}));
vi.mock('react-native-svg', () => ({ default: () => null, Path: () => null }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('react-native-gesture-handler', () => {
  const gesture: unknown = new Proxy(() => undefined, {
    get: () => () => gesture,
    apply: () => gesture,
  });
  const pass = ({ children }: { children: ReactNode }) => children;
  return { Gesture: gesture, GestureDetector: pass, GestureHandlerRootView: pass };
});
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: { children: ReactNode }) => children },
  Easing: { bezier: () => undefined },
  runOnJS: (work: unknown) => work,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withDecay: () => 0,
  withSpring: () => 0,
  withTiming: () => 0,
}));
vi.mock('expo-image', () => ({
  Image: ({
    source,
    cachePolicy,
    ref,
  }: {
    source: { uri: string } | null;
    cachePolicy: string;
    ref?: Ref<HTMLElement>;
  }) => {
    useLayoutEffect(() => {
      if (source && cachePolicy.startsWith('memory')) kept.add(source.uri);
    }, [source, cachePolicy]);
    return <i ref={ref} />;
  },
}));

import type { MessageAttachment } from '@botharness/host-client/conversation';
import { installMediaStore, type MediaStore } from '@botharness/host-client/media-cache';
import { ImageViewer } from '../src/ui/chat/image-viewer';
import { MessageAlbum } from '../src/ui/chat/message-attachments';
import { t } from '../src/ui/strings';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const source = (name: string) => ({
  uri: `https://computer.example/${name}`,
  headers: {},
  cacheKey: name,
  read: (signal: AbortSignal) =>
    new Promise<{ bytes: Uint8Array; mime: string }>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('request-cancelled')));
      arriving.push(() => resolve({ bytes: new Uint8Array(1), mime: 'image/jpeg' }));
    }),
});
const photos = [0, 1, 2].map(
  (index) =>
    ({
      key: `photo${index}`,
      kind: 'image',
      name: `photo${index}.jpg`,
      source: source(`original${index}`),
      preview: source(`small${index}`),
    }) as unknown as MessageAttachment,
);
const step = fc.oneof(
  fc.record({ do: fc.constant('open' as const), photo: fc.nat(2) }),
  fc.record({
    do: fc.constantFrom('close' as const, 'leave' as const, 'gallery' as const),
  }),
  fc.record({ do: fc.constant('arrive' as const), newest: fc.boolean() }),
);

const reopenedWhileSaving = [
  { do: 'open' as const, photo: 0 },
  { do: 'arrive' as const, newest: true },
  { do: 'close' as const },
  { do: 'open' as const, photo: 0 },
  { do: 'arrive' as const, newest: true },
];

it('never keeps an original in memory, whatever photos open, close or arrive late', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 25 }), async (steps) => {
      kept.clear();
      const saved = new Set<string>();
      const writing = new Set<string>();
      let overlaps = 0;
      arriving.length = 0;
      installMediaStore({
        uri: (key: string) => (saved.has(key) ? `file:///${key}` : undefined),
        write: async (key: string) => {
          if (writing.has(key)) overlaps += 1;
          writing.add(key);
          await new Promise<void>((resolve) => arriving.push(resolve));
          writing.delete(key);
          saved.add(key);
          return `file:///${key}`;
        },
        readSettings: () => undefined,
        writeSettings: () => undefined,
        entries: () => [],
      } as unknown as MediaStore);
      const screen = document.createElement('div');
      const root = createRoot(screen);
      let gallery = false;
      const album = (
        <MessageAlbum images={photos} human={false} width={200} onOpenImage={() => {}} />
      );
      const show = (inChat: boolean, open?: MessageAttachment) =>
        act(async () =>
          root.render([
            <div key="gallery">{gallery ? album : null}</div>,
            inChat ? (
              <div key="chat">
                {album}
                <ImageViewer attachment={open} onClose={() => {}} onShare={async () => {}} />
              </div>
            ) : null,
          ]),
        );
      await show(true);
      for (const next of steps) {
        if (next.do === 'open') await show(true, photos[next.photo]);
        else if (next.do === 'close') await show(true);
        else if (next.do === 'gallery') {
          gallery = !gallery;
          await show(true);
        } else if (next.do === 'arrive')
          await act(async () => (next.newest ? arriving.pop() : arriving.shift())?.());
        else await show(false);
      }
      await show(true, photos[0]);
      for (let left = arriving.length; left > 0; left = arriving.length)
        await act(async () => arriving.shift()!());
      expect(overlaps).toBe(0);
      expect(screen.textContent).not.toContain(t.imageUnavailable);
      expect([...kept].filter((uri) => uri.includes('original'))).toEqual([]);
      expect([...kept].filter((uri) => uri.includes('small'))).toHaveLength(photos.length);
      await act(async () => root.unmount());
      installMediaStore(undefined);
    }),
    { numRuns: 60, examples: [[reopenedWhileSaving]] },
  );
});
