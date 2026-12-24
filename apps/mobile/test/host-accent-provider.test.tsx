// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const scope = vi.hoisted(() => ({ filter: '["computer","host-1"]' }));

vi.mock('react-native', async () => ({
  ...(await import('./react-native-shim')),
  Platform: {
    OS: 'android',
    select: (options: { android?: unknown }) => options.android,
  },
}));
vi.mock('../src/host/host-session', () => ({
  useHostSession: () => ({ saved: { hostId: 'host-1' } }),
}));
vi.mock('../src/host/environment-scope', () => ({
  useEnvironmentScope: () => [scope.filter, () => undefined],
}));
vi.mock('../src/host/native-host-look', () => ({
  useHostLook: () => ({
    icon: { kind: 'symbol', id: 'desktop' },
    color: 'blue',
  }),
}));

import { useDesignTheme } from '../src/ui/design/theme';
import { interfacePreferences } from '../src/ui/interface-preferences';
import { HostAccentProvider } from '../src/ui/shell/host-accent-provider';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const THEME_ROSE = '#c2185b';
const HOST_BLUE = '#007aff';

async function mounted() {
  const Probe = () => {
    const theme = useDesignTheme();
    return <span>{`${theme.seed} ${theme.surfaceSeed}`}</span>;
  };
  const view = document.createElement('div');
  const root = createRoot(view);
  await act(async () =>
    root.render(
      <HostAccentProvider>
        <Probe />
      </HostAccentProvider>,
    ),
  );
  return { view, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  scope.filter = '["computer","host-1"]';
  interfacePreferences.setColorSource('theme');
  interfacePreferences.setThemeColor('brand');
});

it('applies the chosen theme colour while one Host is selected', async () => {
  const { view, unmount } = await mounted();
  await act(async () => interfacePreferences.setThemeColor('rose'));
  expect(view.textContent).toBe(`${THEME_ROSE} ${THEME_ROSE}`);
  unmount();
});

it('follows the selected Host colour in Colourful mode and returns at once', async () => {
  interfacePreferences.setThemeColor('rose');
  const { view, unmount } = await mounted();
  await act(async () => interfacePreferences.setColorSource('host'));
  expect(view.textContent).toBe(`${HOST_BLUE} ${HOST_BLUE}`);
  await act(async () => interfacePreferences.setColorSource('theme'));
  expect(view.textContent).toBe(`${THEME_ROSE} ${THEME_ROSE}`);
  unmount();
});

it('keeps the theme colour for All in Colourful mode', async () => {
  scope.filter = 'all';
  interfacePreferences.setThemeColor('rose');
  interfacePreferences.setColorSource('host');
  const { view, unmount } = await mounted();
  expect(view.textContent).toBe(`${THEME_ROSE} ${THEME_ROSE}`);
  unmount();
});
