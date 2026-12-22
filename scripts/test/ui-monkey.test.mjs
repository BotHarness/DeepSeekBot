import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { mulberry32 } from '../seeded-random.mjs';
import { describeAction, pickAction, runMonkey, safeTargets } from '../ui-monkey.mjs';

const target = (name, extra = {}) => ({
  index: 0,
  role: 'button',
  name,
  editable: false,
  external: false,
  ...extra,
});

function fakePage({
  throwOnClick,
  blankAfterClick,
  hangOnClick,
  opensTabOnClick,
  hidesDuringClick,
  deaf,
} = {}) {
  const listeners = { pageerror: new Set(), console: new Set() };
  let clicks = 0;
  let blank = false;
  let hidden = false;
  const shown = new Set();
  const openedTab = { closed: false, close: async () => void (openedTab.closed = true) };
  const untilShown = () =>
    hidden ? new Promise((resolve) => shown.add(resolve)) : Promise.resolve();
  const element = {
    click: async () => {
      if (clicks + 1 === hidesDuringClick && !openedTab.closed) hidden = true;
      await untilShown();
      clicks += 1;
      if (clicks === opensTabOnClick) hidden = true;
      if (clicks === hangOnClick) await new Promise(() => {});
      if (clicks === throwOnClick)
        for (const listener of listeners.pageerror) listener(new Error('boom'));
      if (clicks === blankAfterClick) blank = true;
    },
  };
  const keyboard = {
    down: async () => {},
    up: async () => {},
    press: async () => {},
    type: async () => {},
  };
  const page = {
    openedTab,
    bringToFront: async () => {
      hidden = false;
      for (const resolve of shown) resolve();
      shown.clear();
    },
    browser: () => ({ pages: async () => (openedTab.closed ? [page] : [page, openedTab]) }),
    on: (event, listener) => listeners[event].add(listener),
    off: (event, listener) => listeners[event].delete(listener),
    url: () => 'http://127.0.0.1:1/',
    keyboard,
    clicks: () => clicks,
    evaluate: async (work) =>
      deaf
        ? new Promise(() => {})
        : work.name === 'collectTargets'
          ? { targets: [target('Settings'), target('Channels')], focused: undefined }
          : String(work).includes('visibilityState')
            ? hidden
              ? 'hidden'
              : 'visible'
            : !blank,
    evaluateHandle: async () => ({ asElement: () => element }),
  };
  return page;
}

const run = (page, options = {}) =>
  runMonkey(page, { seed: 3, steps: 30, origin: 'http://127.0.0.1:1', pause: 0, ...options });

const arbitraryTarget = fc.record({
  index: fc.nat(50),
  role: fc.constantFrom('button', 'tab', 'menuitem', 'input', 'a'),
  name: fc.oneof(
    fc.string(),
    fc.constantFrom('Delete Bot', 'Reset data', 'Send', '删除频道', '退出登录', 'Settings'),
  ),
  editable: fc.boolean(),
  external: fc.boolean(),
});

describe('ui monkey', () => {
  it('draws the same numbers for the same seed', () => {
    const draw = (seed) => Array.from({ length: 20 }, mulberry32(seed));
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
    for (const value of draw(7)) expect(value >= 0 && value < 1).toBe(true);
  });

  it('skips destructive controls and links that leave the Host', () => {
    const kept = safeTargets([
      target('Delete Bot'),
      target('删除频道'),
      target('Sign out'),
      target('Send'),
      target('Docs', { role: 'a', external: true }),
      target('Settings'),
      target('Clearly named tab'),
    ]);
    expect(kept.map((entry) => entry.name)).toEqual(['Settings', 'Clearly named tab']);
  });

  it('never acts on an unsafe target, whatever the seed and page', () => {
    fc.assert(
      fc.property(fc.nat(), fc.array(arbitraryTarget, { maxLength: 30 }), (seed, targets) => {
        const random = mulberry32(seed);
        const allowed = new Set(safeTargets(targets));
        for (let step = 0; step < 10; step += 1) {
          const action = pickAction(random, targets);
          if (action.kind !== 'press') expect(allowed.has(action.target)).toBe(true);
          expect(describeAction(action)).toMatch(/^(?:press|click|type) /u);
        }
      }),
    );
  });

  it('replays the same choices from the same seed and page', () => {
    fc.assert(
      fc.property(fc.nat(), fc.array(arbitraryTarget, { maxLength: 30 }), (seed, targets) => {
        const run = () => {
          const random = mulberry32(seed);
          return Array.from({ length: 10 }, () => describeAction(pickAction(random, targets)));
        };
        expect(run()).toEqual(run());
      }),
    );
  });

  it('passes a run with no page error and a live shell', async () => {
    const result = await run(fakePage());
    expect([result.ok, result.steps, result.failedAt]).toEqual([true, 30, undefined]);
  });

  it('fails at the step that raised an uncaught page error', async () => {
    const result = await run(fakePage({ throwOnClick: 2 }));
    const step = result.actions.filter((entry) => entry.action.startsWith('click'))[1].step;
    expect(result.ok).toBe(false);
    expect(result.failedAt).toBe(step);
    expect(result.pageErrors).toEqual([{ step, message: 'boom' }]);
  });

  it('stops at the step that left a blank shell', async () => {
    const result = await run(fakePage({ blankAfterClick: 1 }));
    expect(result.ok).toBe(false);
    expect(result.blankAt).toBe(result.steps);
    expect(result.actions.at(-1).action).toMatch(/^click /u);
  });

  it('never presses an activation key while a destructive control has focus', () => {
    fc.assert(
      fc.property(fc.nat(), fc.array(arbitraryTarget, { maxLength: 10 }), (seed, targets) => {
        const random = mulberry32(seed);
        for (let step = 0; step < 20; step += 1) {
          const action = pickAction(random, targets, target('Delete Bot'));
          if (action.kind === 'press') expect(action.key).not.toBe('Space');
        }
      }),
    );
  });

  it('fails a run whose setup already raised a page error', async () => {
    const result = await run(fakePage(), { setupErrors: ['setup boom'] });
    expect([result.ok, result.failedAt]).toEqual([false, 0]);
    expect(result.pageErrors[0]).toEqual({ step: 0, message: 'setup boom' });
  });

  it('stops at an action that never finishes instead of acting over it', async () => {
    const result = await run(fakePage({ hangOnClick: 1 }), { stallMs: 20 });
    expect(result.ok).toBe(false);
    expect(result.stalledAt).toBe(result.steps);
    expect(result.actions.at(-1)).toMatchObject({ stalled: true });
  });

  it('returns to the Host page when a control opens another tab', async () => {
    const page = fakePage({ opensTabOnClick: 2 });
    const result = await run(page, { stallMs: 20 });
    expect([result.ok, result.steps, result.stalledAt]).toEqual([true, 30, undefined]);
    expect(page.openedTab.closed).toBe(true);
  });

  it('finishes a pending click once after the Host page is shown again', async () => {
    const page = fakePage({ hidesDuringClick: 2 });
    const result = await run(page, { stallMs: 20 });
    expect([result.ok, result.steps, result.stalledAt]).toEqual([true, 30, undefined]);
    const clicked = result.actions.filter((entry) => entry.action.startsWith('click'));
    expect(page.clicks()).toBe(clicked.length);
  });

  it('reports a page that stops answering instead of waiting for it', async () => {
    const result = await run(fakePage({ deaf: true }), { stallMs: 20 });
    expect([result.ok, result.stalledAt, result.steps]).toEqual([false, 1, 1]);
  });
});
