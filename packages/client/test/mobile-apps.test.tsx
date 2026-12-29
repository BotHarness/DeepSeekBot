// @vitest-environment jsdom
import { createElement } from 'react';
import { type ReactNode } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MobileAppsEntry, TESTFLIGHT_URL } from '../src/client/mobile-apps.js';
import { MOBILE_APPS_CSS } from '../src/client/mobile-apps-styles.js';
import { RequestHeading } from '../src/client/ds/request-card.js';
import { COMMUNITY } from '../src/client/community-links.js';
import { zhTranslate as t } from '../src/client/locale.js';

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...(await import('./primitive-mocks.js')).shellPrimitives(),
}));
vi.mock('../src/client/ds/tooltip.js', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});

async function render(onPair?: () => void) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MobileAppsEntry t={t} onPair={onPair} />));
  const entry = host.querySelector<HTMLButtonElement>(
    `button[aria-label="${t('mobileApps.open')}"]`,
  )!;
  return { root, entry };
}

const hint = () => document.querySelector('.bh-mobile-apps-hint');
const panel = () => document.querySelector<HTMLElement>('.bh-mobile-apps-popover');

it('hints at the mobile apps until the entry is opened once, then stays quiet', async () => {
  const first = await render();
  expect(hint()?.textContent).toContain(t('mobileApps.hintTitle'));
  expect(panel()).toBeNull();

  await act(async () => first.entry.click());
  expect(hint()).toBeNull();
  expect(first.entry.getAttribute('aria-expanded')).toBe('true');
  const links = [...panel()!.querySelectorAll('a')].map((a) => a.href);
  expect(links).toEqual([
    TESTFLIGHT_URL,
    'https://play.google.com/store/apps/details?id=app.deepseekbot.mobile',
    COMMUNITY.discord,
  ]);
  expect(panel()!.textContent).toContain(COMMUNITY.qqGroup);

  await act(async () =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(panel()).toBeNull();
  await act(async () => first.root.unmount());

  const again = await render();
  expect(hint()).toBeNull();
  await act(async () => again.root.unmount());
});

it('dismissing the hint remembers it without opening the panel', async () => {
  const { root } = await render();
  const dismiss = hint()!.querySelector<HTMLButtonElement>(
    `button[aria-label="${t('mobileApps.dismiss')}"]`,
  )!;
  await act(async () => dismiss.click());
  expect(hint()).toBeNull();
  expect(panel()).toBeNull();
  expect(localStorage.getItem('botharness/mobile-apps/seen')).toBe('1');
  expect(document.activeElement?.getAttribute('aria-label')).toBe(t('mobileApps.open'));
  await act(async () => root.unmount());
});

it('the hint action opens the ways to get each app', async () => {
  const { root } = await render();
  const action = [...hint()!.querySelectorAll('button')].find(
    (button) => button.textContent === t('mobileApps.hintAction'),
  )!;
  await act(async () => action.click());
  expect(panel()?.querySelector('[data-platform="ios"]')?.textContent).toContain('TestFlight');
  const android = panel()?.querySelector('[data-platform="android"]');
  expect(android?.textContent).toContain('Google Play 安装');
  expect(android?.textContent).toContain('Discord');
  await act(async () => root.unmount());
});

it('starts pairing from the download surface and closes it before opening the connection flow', async () => {
  const onPair = vi.fn();
  const { root, entry } = await render(onPair);
  await act(async () => entry.click());
  const action = [...panel()!.querySelectorAll('button')].find(
    (button) => button.textContent === t('mobileApps.pair'),
  )!;
  await act(async () => action.click());
  expect(onPair).toHaveBeenCalledOnce();
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(entry);
  await act(async () => root.unmount());
});

it('the hint follows its button when the layout around it settles', async () => {
  const observers: { callback: () => void; targets: Element[]; connected: boolean }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly entry;
      constructor(callback: () => void) {
        this.entry = { callback, targets: [] as Element[], connected: true };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      disconnect() {
        this.entry.connected = false;
      }
    },
  );
  const { root, entry } = await render();
  try {
    const [observer] = observers.filter(({ targets }) => targets.includes(entry.parentElement!));
    expect(observer?.targets).toContain(document.body);
    vi.spyOn(entry, 'getBoundingClientRect').mockReturnValue(new DOMRect(14, 600, 32, 32));
    await act(async () => observer!.callback());
    expect(document.querySelector<HTMLElement>('.bh-mobile-apps-hint')!.style.left).toBe('54px');

    await act(async () => root.unmount());
    expect(observer!.connected).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('the hint gives way to a request that waits for an answer', async () => {
  const style = document.createElement('style');
  style.textContent = MOBILE_APPS_CSS;
  document.body.append(style);
  const { root } = await render();
  const shown = () => getComputedStyle(hint()!).display !== 'none';
  expect(shown()).toBe(true);

  const card = document.createElement('div');
  document.body.append(card);
  const request = createRoot(card);
  await act(async () =>
    request.render(createElement(RequestHeading, { pending: 'waiting', children: 'Tool' })),
  );
  expect(shown()).toBe(false);

  await act(async () => request.render(createElement(RequestHeading, { children: 'Tool' })));
  expect(shown()).toBe(true);
  await act(async () => request.unmount());
  await act(async () => root.unmount());
});
