// @vitest-environment jsdom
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
