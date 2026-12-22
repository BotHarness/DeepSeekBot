---
name: verify-assignment-inbox
description: Model-check that a Bot's harvest of Assignment Reports and Host lifecycle notices always goes idle and leaves no completion notice behind, with TLA+. Use when a change touches collectInbox, coalesceInbox, onlyPairedLifecycle or INBOX_WINDOW in inbox-harvest.ts, hasPendingAssignmentReport or settleSeenPairedNotices in assignments/events.ts, or verification/assignment-inbox/.
---

# Verify the Assignment Inbox

Two rules read the same Inbox rows. `hasPendingAssignmentReport` decides whether to schedule another harvest, and the harvest decides which rows to settle. When they disagree, the Host schedules harvests forever and the app goes blank ([#6305](https://github.com/BotHarness/DeepSeekBot/issues/6305)). `verification/assignment-inbox/AssignmentInbox.tla` holds both rules and checks every order of arrivals against them ([ADR-0077](../../../docs/decisions/inbox.md#adr-0077)).

It checks two rules:

- **GoesIdle** (a liveness property, checked under weak fairness): the harvest always goes idle again. If this breaks, one CPU core stays busy and the window goes blank.
- **NoNoticeLeftBehind**: the turn that settles a report also settles its waiting completion notice. If this breaks, the notice stays pending until something unrelated wakes the Bot.

## When to run it

Run both checks when a diff touches a function named in the description:

```bash
node scripts/verify-tla.mjs assignment-inbox
pnpm exec vitest run packages/core/test/inbox-harvest-operations.property.test.ts
```

The first checks the design. The second drives random arrivals and Host restarts through the real core, so it also catches code that no longer matches the model. For a longer run, set `INBOX_OPERATIONS_RUNS` and `INBOX_OPERATIONS_SEED`.

- `AssignmentInbox.cfg` and `AssignmentInboxWide.cfg` are the real code with a window of two and three rows. Every rule must hold.
- Each `AssignmentInboxBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break.

## Reading a failure

For GoesIdle, TLC prints arrivals that end with `harvest = "queued"` and rows that no longer change. Name the pending row that `Ready` sees and `SettledNow` leaves out. Then decide:

- **A real bug**: the code allows that order. Report it in the code's words, and do not weaken the rule.
- **A modeling error**: the model allows a step the code does not. Fix the model.

The property test prints the shortest failing list of arrivals, which can go straight into a regression test.

## Coverage

| Model | Code |
| --- | --- |
| Ready | `hasPendingAssignmentReport` in [events.ts](../../../packages/core/src/features/assignments/events.ts) |
| Completion | `recordCompletedAssignment` in [reporting.ts](../../../packages/core/src/features/assignments/reporting.ts) |
| Collected, Covered | `collectInbox` and `noticesOutsideWindow` in [inbox-harvest.ts](../../../packages/core/src/features/activity/inbox-harvest.ts) |
| OwnRow | `coalesceInbox` |
| OnlyCompletions, Skips | `onlyPairedLifecycle` and `runHarvestTurn` |
| Harvest | `runHarvestTurn` and the `finally` of `scheduleHarvest` |

## Not covered

- The retry backoff in `recheckHarvest`. It limits the harm of a disagreement, and the model checks that there is none.
- Turns that fail. `verification/harvest` covers failure and replay for messages.
- Progress reports, open asks, the completion digest hold, schedules and external sources.
