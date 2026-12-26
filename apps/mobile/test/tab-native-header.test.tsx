// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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

const { TabNativeHeader } = await import('../src/ui/shell/tab-native-header');

function options(glass: boolean) {
  renderToStaticMarkup(
    <TabNativeHeader title="Chats" leading={createElement('span')} glass={glass} />,
  );
  const result = captured.options! as {
    headerTransparent?: boolean;
    headerStyle?: object;
    scrollEdgeEffects?: object;
    unstable_headerLeftItems: () => { hidesSharedBackground: boolean }[];
  };
  const left = result.unstable_headerLeftItems();
  return { ...result, left: left[0] };
}

describe('Chats native header', () => {
  it('keeps the bar translucent before Liquid Glass so returning from a chat never relayouts', () => {
    const header = options(false);
    expect(header.headerTransparent).toBe(true);
    expect(header.headerStyle).toHaveProperty('backgroundColor');
    expect(header.scrollEdgeEffects).toBeUndefined();
    expect(header.left?.hidesSharedBackground).toBe(true);
  });

  it('floats glass chips over a soft scroll edge on Liquid Glass', () => {
    const header = options(true);
    expect(header.headerTransparent).toBe(true);
    expect(header.headerStyle).toEqual({});
    expect(header.scrollEdgeEffects).toMatchObject({ top: 'soft', bottom: 'soft' });
    expect(header.left?.hidesSharedBackground).toBe(false);
  });
});

describe('Chats search on iPhone', () => {
  type SearchBar = {
    onChangeText(event: { nativeEvent: { text: string } }): void;
    onFocus(): void;
    onBlur(): void;
    onCancelButtonPress(): void;
  };
  const field = () => captured.options!['headerSearchBarOptions'] as SearchBar | undefined;

  async function openSearch() {
    const onCancel = vi.fn();
    const root = createRoot(document.createElement('div'));
    await act(async () =>
      root.render(
        <TabNativeHeader
          title="Chats"
          leading={createElement('span')}
          search={{ placeholder: 'Search', label: 'Search', onChange: () => {}, onCancel }}
        />,
      ),
    );
    const items = captured.options!['unstable_headerRightItems'] as () => { onPress(): void }[];
    await act(async () => items()[0]!.onPress());
    act(() => field()!.onFocus());
    return { onCancel, root };
  }

  it('keeps the field while it holds text and the keyboard closes', async () => {
    const { onCancel, root } = await openSearch();
    act(() => field()!.onChangeText({ nativeEvent: { text: 'ada' } }));
    act(() => field()!.onBlur());
    expect(field()).toBeDefined();
    expect(onCancel).not.toHaveBeenCalled();
    act(() => field()!.onChangeText({ nativeEvent: { text: '' } }));
    act(() => field()!.onBlur());
    expect(field()).toBeUndefined();
    act(() => root.unmount());
  });

  it('closes the field and shows every chat when the search is closed after typing', async () => {
    const { onCancel, root } = await openSearch();
    const search = field()!;
    act(() => search.onChangeText({ nativeEvent: { text: 'ada' } }));
    act(() => search.onBlur());
    act(() => search.onCancelButtonPress());
    act(() => search.onChangeText({ nativeEvent: { text: '' } }));
    expect(field()).toBeUndefined();
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it('clears the search when a result opens, so Back shows the full list', async () => {
    const { onCancel, root } = await openSearch();
    act(() => field()!.onChangeText({ nativeEvent: { text: 'ada' } }));
    act(() => field()!.onBlur());
    act(() => captured.leave!());
    expect(field()).toBeUndefined();
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });
});
