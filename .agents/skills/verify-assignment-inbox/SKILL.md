---
name: verify-assignment-inbox
description: Model-check that a Bot's harvest of Assignment Reports and Host lifecycle notices always goes idle, leaves no completion notice behind and never repeats a row after a side effect, with TLA+. Use when a change touches collectInbox, coalesceInbox, onlyPairedLifecycle or INBOX_WINDOW in inbox-harvest.ts, hasPendingAssignmentReport or settleSeenPairedNotices in assignments/events.ts, setObserved or recoverInterruptedAttempts, or verification/assignment-inbox/.
---

# Verify the Assignment Inbox

Two rules read the same Inbox rows. `hasPendingAssignmentReport` decides whether to schedule another harvest, and the harvest decides which rows to settle. When they disagree, the Host schedules harvests forever and the app goes blank ([#6305](https://github.com/BotHarness/DeepSeekBot/issues/6305)). `verification/assignment-inbox/AssignmentInbox.tla` holds both rules and checks every order of arrivals against them ([ADR-0077](../../../docs/decisions/inbox.md#adr-0077)).

It checks three rules:

- **GoesIdle** (a liveness property, checked under weak fairness): the harvest always goes idle again. If this breaks, one CPU core stays busy and the window goes blank.
- **NoNoticeLeftBehind**: the turn that settles a report also settles its waiting completion notice. If this breaks, the notice stays pending until something unrelated wakes the Bot.
- **NoRepeatAfterSideEffect**: a row stays out of later turns once a failed or stopped turn may have acted on it ([#6329](https://github.com/BotHarness/DeepSeekBot/issues/6329)). If this breaks, the Bot gets the same report on every turn and can act on it twice.

## When to run it

Run every check when a diff touches a function named in the description:

```bash
node scripts/verify-tla.mjs assignment-inbox
pnpm exec vitest run packages/core/test/inbox-harvest-operations.property.test.ts packages/core/test/inbox-turn-outcomes.property.test.ts
```

The first checks the design. The tests drive the real core, so they also catch code that no longer matches the model. The first drives random arrivals and Host restarts between turns. The second makes turns fail, get stopped or lose the Host, each before or after a side effect, and includes Human DMs and Group mentions. For a longer run, set `INBOX_OPERATIONS_RUNS`, `INBOX_OPERATIONS_SEED` and `INBOX_OPERATIONS_LIMIT_MS`, or the same three names with `INBOX_TURNS`. A run that hits its time limit fails.

- `AssignmentInbox.cfg` and `AssignmentInboxWide.cfg` are the real code with a window of two and three rows. Every rule must hold.
- Each `AssignmentInboxBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break.

## Reading a failure

For GoesIdle, TLC prints arrivals that end with `harvest = "queued"` and rows that no longer change. Name the pending row that `Ready` sees and `SettledNow` leaves out. Then decide:

- **A real bug**: the code allows that order. Report it in the code's words, and do not weaken the rule.
- **A modeling error**: the model allows a step the code does not. Fix the model.

A property test prints the shortest failing list of operations, which can go straight into a regression test.

## Coverage

| Model | Code |
| --- | --- |
| Ready | `hasPendingAssignmentReport` in [events.ts](../../../packages/core/src/features/assignments/events.ts) |
| Completion | `recordCompletedAssignment` in [reporting.ts](../../../packages/core/src/features/assignments/reporting.ts) |
| Collected, Covered | `collectInbox` and `noticesOutsideWindow` in [inbox-harvest.ts](../../../packages/core/src/features/activity/inbox-harvest.ts) |
| OwnRow | `coalesceInbox` |
| OnlyCompletions, Skips | `onlyPairedLifecycle` and `runHarvestTurn` |
| Harvest | `runHarvestTurn` and the `finally` of `scheduleHarvest` |
| Fail | the `catch` of `runHarvestTurn` and `setObserved` in [runtime-admissions.ts](../../../packages/core/src/features/activity/runtime-admissions.ts) |

## Not covered

- The retry backoff in `recheckHarvest`. It limits the harm of a disagreement, and the model checks that there is none.
- A Host that dies while a turn shows a report. Recovery marks that report `needs-repair` even without a side effect; the turn outcome test covers it.
- Progress reports, open asks, the completion digest hold, schedules and external sources.
