// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...(await import('./primitive-mocks.js')).shellPrimitives(),
}));

import type { BridgeCall } from '../src/client/bridge.js';
import { zhTranslate, type BotHarnessTranslate } from '../src/client/locale.js';
import { ReleaseNotesController } from '../src/client/release-notes.js';
import { ReleaseSettings } from '../src/client/release-notes-view.js';

const t = zhTranslate as unknown as BotHarnessTranslate;
const NIGHTLY = '1.8.2-nightly.20261222.1';
const stable = { channel: 'stable', version: '1.8.1', runningNightly: false, backupRequired: true };
const backup = { path: '/b/one', version: '1.8.1', createdAt: '2026-12-22', bytes: 1 };

let unmount: (() => void) | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

async function open(
  set: (channel: unknown) => Awaited<ReturnType<BridgeCall>>,
  state: Record<string, unknown> | null = stable,
  version = '1.8.1',
) {
  let channel = String(state?.['channel']);
  const call = vi.fn<BridgeCall>(async (endpoint, payload) => {
    if (endpoint === 'releaseInfo')
      return {
        ok: true,
        value: { version, identity: { kind: 'release', version }, releases: [] },
      };
    if (endpoint === 'releaseUpdate')
      return {
        ok: true,
        value:
          channel === 'nightly' && version !== NIGHTLY
            ? {
                status: 'available',
                current: version,
                latest: NIGHTLY,
                releases: [],
                installable: true,
              }
            : { status: 'current', current: version, latest: version },
      };
    if (endpoint === 'releaseChannel')
      return state === null
        ? { ok: false, error: { code: 'not-found', message: 'old Host', details: {} } }
        : { ok: true, value: state };
    if (endpoint === 'releaseChannelSet') {
      const result = set(payload['channel']);
      if (result.ok) channel = String(payload['channel']);
      return result;
    }
    if (endpoint === 'updateRun') return { ok: true, value: null };
    throw new Error(`unexpected ${endpoint}`);
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const controller = new ReleaseNotesController(call, undefined);
  await act(async () => {
    root.render(createElement(ReleaseSettings, { releaseNotes: controller, t }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
  return call;
}

async function press(label: string) {
  const button = [...document.body.querySelectorAll('button')].find(
    (element) => element.textContent === label,
  )!;
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const sets = (call: Awaited<ReturnType<typeof open>>) =>
  call.mock.calls.filter(([endpoint]) => endpoint === 'releaseChannelSet');

it('backs up through a confirmation, then offers the nightly', async () => {
  const call = await open(() => ({
    ok: true,
    value: { ...stable, channel: 'nightly', backupRequired: false, backup },
  }));
  await press(t('releaseChannel.nightly'));
  expect(document.body.textContent).toContain(t('releaseChannel.nightlyConfirm'));
  expect(sets(call)).toEqual([]);
  await press(t('releaseChannel.confirm.cancel'));
  expect(sets(call)).toEqual([]);
  await press(t('releaseChannel.nightly'));
  await press(t('releaseChannel.confirm.action'));
  expect(sets(call)).toEqual([['releaseChannelSet', { channel: 'nightly' }]]);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.querySelector('[data-release-channel="nightly"]')).not.toBeNull();
  expect(document.body.querySelector(`[data-release-update="${NIGHTLY}"]`)).not.toBeNull();
  expect(document.body.querySelector('[data-release-channel-restore]')?.textContent).toContain(
    '/b/one',
  );
});

it('stays on Stable and explains a failed backup inside the dialog', async () => {
  await open(() => ({
    ok: false,
    error: { code: 'snapshot-changed', message: 'changed', details: {} },
  }));
  await press(t('releaseChannel.nightly'));
  await press(t('releaseChannel.confirm.action'));
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
    t('releaseChannel.error.changed'),
  );
  expect(document.body.querySelector('[data-release-channel="stable"]')).not.toBeNull();
});

it('marks a running nightly and returns to Stable without a backup', async () => {
  const running = {
    channel: 'nightly',
    version: NIGHTLY,
    runningNightly: true,
    backupRequired: false,
    backup,
  };
  const call = await open(
    () => ({ ok: true, value: { ...running, channel: 'stable' } }),
    running,
    NIGHTLY,
  );
  expect(document.body.querySelector('[data-release-nightly]')?.textContent).toBe(
    t('releaseChannel.nightly'),
  );
  await press(t('releaseChannel.stable'));
  expect(sets(call)).toEqual([['releaseChannelSet', { channel: 'stable' }]]);
  expect(document.body.textContent).toContain(t('releaseChannel.leavingDescription'));
});

it('hides the choice on a Host that does not have it', async () => {
  await open(() => ({ ok: true, value: stable }), null);
  expect(document.body.querySelector('[data-release-channel]')).toBeNull();
});
