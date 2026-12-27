// @vitest-environment jsdom
import fc from 'fast-check';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const { drawn, configureCache } = vi.hoisted(() => ({
  drawn: [] as Record<string, unknown>[],
  configureCache: vi.fn(),
}));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('react-native', async () => await import('./react-native-shim'));
vi.mock('react-native-svg', () => ({ default: () => null, Path: () => null }));
vi.mock('expo-image', () => ({
  Image: Object.assign(
    ({ ref: _ref, ...props }: Record<string, unknown>) => {
      drawn.push(props);
      return null;
    },
    { configureCache },
  ),
}));

import type { MessageAttachment } from '@botharness/host-client/conversation';
import { installMediaStore, type MediaStore } from '@botharness/host-client/media-cache';
import { Platform } from 'react-native';
import { IMAGE_MEMORY_LIMIT_BYTES, limitImageMemory } from '../src/host/native-image-memory';
import { MessageAlbum } from '../src/ui/chat/message-attachments';
import { ResourceImage } from '../src/ui/primitives/resource-image';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  drawn.length = 0;
  installMediaStore(undefined);
});

async function draw(element: ReactElement) {
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(element));
  return drawn.at(-1)!;
}

const source = { uri: 'https://computer.example/a1', headers: {}, cacheKey: 'photo:1' };

it.each([
  ['disk', 'none'],
  ['none', 'none'],
  ['memory-disk', 'memory'],
] as const)('draws a saved file with %s as %s in memory', async (asked, used) => {
  installMediaStore({
    uri: () => 'file:///cache/photo',
    readSettings: () => undefined,
    writeSettings: () => undefined,
    entries: () => [],
  } as unknown as MediaStore);
  const props = await draw(<ResourceImage source={source} cachePolicy={asked} />);
  expect(props).toMatchObject({ cachePolicy: used, source: { uri: 'file:///cache/photo' } });
});

it.each([
  ['an original with no small copy', undefined, true],
  ['a small copy', { uri: 'https://computer.example/a1?variant=800', headers: {} }, false],
])('decodes %s at bubble size: %s', async (_name, preview, early) => {
  const image = {
    key: 'a1',
    kind: 'image',
    name: 'photo.png',
    source: { uri: source.uri, headers: {} },
    preview,
  } as unknown as MessageAttachment;
  const props = await draw(
    <MessageAlbum images={[image]} human={false} width={200} onOpenImage={() => undefined} />,
  );
  expect(props['enforceEarlyResizing']).toBe(early);
});

const TILE = 200;
const photo = (size: object) =>
  ({
    key: 'a1',
    kind: 'image',
    name: 'photo.png',
    source: { uri: source.uri, headers: {} },
    ...size,
  }) as unknown as MessageAttachment;
const album = (first: MessageAttachment) => (
  <MessageAlbum
    images={[first, ...[2, 3, 4].map((n) => ({ ...first, key: `a${n}` }))]}
    human={false}
    width={TILE * 2}
    onOpenImage={() => undefined}
  />
);
type Frame = { width: number; height: number; left: number; top: number };
function expectSharp(frame: Frame, width: number, height: number) {
  const scale = Math.min(frame.width / width, frame.height / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  expect(drawnWidth).toBeGreaterThanOrEqual(TILE - 0.01);
  expect(drawnHeight).toBeGreaterThanOrEqual(TILE - 0.01);
  expect(Math.min(drawnWidth, drawnHeight)).toBeCloseTo(TILE, 1);
  expect(frame.left).toBeCloseTo((TILE - frame.width) / 2, 3);
  expect(frame.top).toBeCloseTo((TILE - frame.height) / 2, 3);
}

it('decodes an original of any shape large enough to fill its tile, and no larger', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 12_000 }),
      fc.integer({ min: 1, max: 12_000 }),
      async (width, height) => {
        const props = await draw(album(photo({ width, height })));
        expectSharp(props['style'] as Frame, width, height);
        act(() => root!.unmount());
      },
    ),
    { numRuns: 100 },
  );
});

it('sizes an original of unknown shape once it has loaded', async () => {
  const props = await draw(album(photo({})));
  expect(props['style']).toMatchObject({ width: TILE, height: TILE });
  const load = props['onLoad'] as (event: object) => void;
  act(() => load({ source: { width: 200, height: 100 } }));
  expectSharp(drawn.at(-1)!['style'] as Frame, 4000, 2000);
});

it('limits how much memory iPhone images may keep', () => {
  const os = Platform.OS;
  try {
    Object.assign(Platform, { OS: 'android' });
    limitImageMemory();
    expect(configureCache).not.toHaveBeenCalled();
    Object.assign(Platform, { OS: 'ios' });
    limitImageMemory();
    expect(configureCache).toHaveBeenCalledWith({ maxMemoryCost: IMAGE_MEMORY_LIMIT_BYTES });
  } finally {
    Object.assign(Platform, { OS: os });
  }
});
