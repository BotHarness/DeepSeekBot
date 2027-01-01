// @vitest-environment jsdom
import fc from 'fast-check';
import { act, createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

interface TourCallbacks {
  onFinished(): void;
  onSkip(): void;
}
const tour = vi.hoisted(() => ({ live: undefined as TourCallbacks | undefined }));
vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => ({
  ...(await import('./primitive-mocks.js')).shellPrimitives(),
}));
vi.mock('../src/client/model-picker.js', () => ({ ModelPicker: () => null }));
vi.mock('../src/client/onboarding-memory.js', () => ({ OnboardingMemory: () => null }));
vi.mock('../src/client/onboarding-binding.js', () => ({ OnboardingAppBinding: () => null }));
vi.mock('../src/client/bot-settings-open.js', () => ({ openModelsSettings: vi.fn() }));
vi.mock('../src/client/internal-tour.js', () => ({
  startInternalTour: (_steps: unknown, callbacks: TourCallbacks) => {
    tour.live = callbacks;
    return () => {
      if (tour.live === callbacks) tour.live = undefined;
    };
  },
}));

import type { OnboardingSnapshot, TutorialAction } from '../../core/src/onboarding/types.js';
import type { BridgeActions } from '../src/client/actions.js';
import { zhTranslate } from '../src/client/locale.js';
import { onboardingDialogOpen } from '../src/client/onboarding-dialog.js';
import { onboardingFor } from '../src/client/onboarding.js';
import { OnboardingOverlay, OnboardingSetting } from '../src/client/onboarding-view.js';
import { store } from '../src/client/store.js';

const operations = [
  'enter',
  'leave',
  'press',
  'close-welcome',
  'finish',
  'skip',
  'skip-elsewhere',
  'pause-elsewhere',
  'show-hint',
  'close-hint',
] as const;
type Operation = (typeof operations)[number];

function profile() {
  const saved: OnboardingSnapshot & { journey: { version: 2; done: boolean } } = {
    profileId: 'operations',
    completed: false,
    preparation: 'ready',
    tutorial: 'not-started',
    channelId: 'dm-ada',
    defaultBotSlug: 'ada',
    journey: { version: 2, done: false },
  };
  const actions = {
    onboarding: async (_slug?: string, action?: TutorialAction) => {
      if (action === 'restart') saved.journey.done = false;
      if (action === 'finish') saved.journey.done = true;
      if (action !== undefined)
        saved.tutorial =
          action === 'skip'
            ? 'skipped'
            : action === 'pause' || action === 'finish'
              ? 'paused'
              : 'active';
      return { ...saved, journey: { ...saved.journey } };
    },
    load: async () => {},
    openChannel: async () => {},
    telemetryEvent: () => {},
  };
  return { saved, bridge: actions as unknown as BridgeActions };
}

async function run(steps: readonly Operation[]): Promise<void> {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  sessionStorage.clear();
  store.setMode('bot');
  tour.live = undefined;
  const { saved, bridge } = profile();
  const controller = onboardingFor(bridge);
  const container = document.createElement('div');
  container.dataset['workspaceEnabled'] = '';
  document.body.append(container);
  const root = createRoot(container);
  let inside = false;
  let hint: HTMLElement | undefined;
  const settle = (work: () => void) =>
    act(async () => {
      work();
      await new Promise((resolve) => setTimeout(resolve));
    });
  const render = () =>
    root.render(
      createElement(
        Fragment,
        null,
        inside ? createElement(OnboardingOverlay, { actions: bridge, t: zhTranslate }) : null,
        createElement(OnboardingSetting, {
          actions: bridge,
          closeBotSettings: () => {},
          t: zhTranslate,
        }),
      ),
    );
  const welcome = () => controller.getSnapshot().intro !== undefined;
  const guide = () => tour.live !== undefined && !onboardingDialogOpen(document);
  const perform: Record<Operation, () => Promise<void> | undefined> = {
    enter: () => {
      inside = true;
      return settle(render);
    },
    leave: () => {
      inside = false;
      return settle(render);
    },
    press: () =>
      inside && !welcome() ? settle(() => container.querySelector('button')!.click()) : undefined,
    'close-welcome': () =>
      inside && welcome() ? settle(() => void controller.closeIntro()) : undefined,
    finish: () => (guide() && !welcome() ? settle(() => tour.live!.onFinished()) : undefined),
    skip: () => (guide() && !welcome() ? settle(() => tour.live!.onSkip()) : undefined),
    'skip-elsewhere': () => elsewhere('skipped'),
    'pause-elsewhere': () => elsewhere('paused'),
    'show-hint': () => {
      if (hint !== undefined) return undefined;
      hint = document.createElement('div');
      hint.className = 'bh-mobile-apps-hint';
      hint.setAttribute('role', 'dialog');
      hint.getClientRects = () => [new DOMRect(0, 0, 260, 120)] as unknown as DOMRectList;
      return settle(() => document.body.append(hint!));
    },
    'close-hint': () => settle(() => hint?.remove()),
  };
  const elsewhere = (tutorial: 'skipped' | 'paused') => {
    if (!inside || saved.tutorial !== 'active') return undefined;
    saved.tutorial = tutorial;
    return settle(() => void controller.refresh());
  };
  try {
    let entered = false;
    for (const step of steps) {
      const performed = perform[step]();
      if (performed === undefined) continue;
      await performed;
      if (step === 'enter' && !entered) {
        entered = true;
        expect(welcome(), 'a new user sees the welcome pages').toBe(true);
      }
      if (step === 'press')
        expect(welcome() || guide(), 'the button opens the tutorial').toBe(true);
      if (inside && saved.tutorial === 'active' && !saved.journey.done)
        expect(welcome() || guide(), `an active tutorial shows after ${step}`).toBe(true);
      if (!inside) expect(guide(), 'no guide outside Bot mode').toBe(false);
      expect(controller.getSnapshot().checklistOpen).toBe(false);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    hint?.remove();
  }
}

it.each<[string, Operation[]]>([
  ['the phone hint is open first', ['show-hint', 'enter', 'close-welcome']],
  ['the person left during the guide', ['enter', 'close-welcome', 'leave', 'enter', 'press']],
  ['the person skipped the guide', ['enter', 'close-welcome', 'skip', 'press', 'close-welcome']],
  ['the tutorial is finished', ['enter', 'close-welcome', 'finish', 'press', 'close-welcome']],
  ['another window paused it', ['enter', 'close-welcome', 'pause-elsewhere', 'press']],
])('opens the tutorial when %s', (_name, steps) => run(steps));

it('opens the tutorial in any order of operations', async () => {
  const seed = process.env['TUTORIAL_OPEN_OPERATIONS_SEED'];
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...operations), { maxLength: 24 }), run),
    {
      numRuns: Number(process.env['TUTORIAL_OPEN_OPERATIONS_RUNS'] ?? 60),
      ...(seed === undefined ? {} : { seed: Number(seed) }),
    },
  );
});
