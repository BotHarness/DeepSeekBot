---
name: verify-tutorial-open
description: Model-check that the tutorial opens for a new user and from Bot settings, and that an unfinished tutorial always shows something, with TLA+. Use when a change touches refresh, closeIntro, openTutorial, tutorialAction, pauseGuide or finishTour in packages/client/src/client/onboarding.ts, tryAutoOpen in onboarding-view.tsx, onboarding-dialog.ts, the phone hint in mobile-apps.tsx, or verification/tutorial-open/.
---

# Verify that the tutorial opens

The tutorial has two parts: the welcome pages, and the guide that points at the views. The Host saves how far the person got, and each window decides what to show. "Continue tutorial" once saved `active` and showed nothing, and the phone hint held back the welcome pages ([#6469](https://github.com/BotHarness/DeepSeekBot/issues/6469)). `verification/tutorial-open/TutorialOpen.tla` checks every order of entering, leaving, finishing, skipping, pressing the button and changes from another window.

It checks three rules:

- **PressOpens**: the button in Bot settings opens the welcome pages or the guide.
- **ActiveShows**: in Bot mode, an unfinished tutorial that is saved as `active` shows one of them.
- **Welcomes**: an open phone hint never holds the tutorial back.

## When to run it

```bash
node scripts/verify-tla.mjs tutorial-open
pnpm exec vitest run packages/client/test/tutorial-open-operations.property.test.ts
```

The second command runs the real overlay, settings button and controller in random orders. For a longer run, set `TUTORIAL_OPEN_OPERATIONS_RUNS` or `TUTORIAL_OPEN_OPERATIONS_SEED`.

- `TutorialOpen.cfg` is the real code. Every rule must hold.
- Each `TutorialOpenBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break.

## Not covered

- A dialog that the person opens. The tutorial waits for it, and `onboarding-overlay.test.ts` and `internal-tour.test.ts` check that.
- A failed or reordered answer of the Host.
- The old tutorial without welcome pages, and a window without the workspace, which has no guide.
- How the guide looks. Check it on a real Host with `verify-deepseekbot`.
