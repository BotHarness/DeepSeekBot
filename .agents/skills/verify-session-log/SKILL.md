---
name: verify-session-log
description: Model-check that reading a Session's log returns every event that was there when the read began and leaves nothing in memory, with TLA+. Use when a change touches readSessionLog in sessions/session-log.ts, a caller that reads a whole Session log, summarizeSessionTranscript or transcriptWindow, the pinned DSH version of dsh-session-query, or verification/session-log/.
---

# Verify the Session log reader

`readSessionLog` borrows a log from DSH instead of copying and validating it, because a copy of a very large Session blocked the whole Host for seconds ([#6427](https://github.com/BotHarness/DeepSeekBot/issues/6427)). A borrowed log is only safe while DSH keeps its side of the deal. `verification/session-log/SessionLog.tla` holds both sides and checks every order of opening, appending, saving, closing and reading for two Sessions, two readers and a cache of one log.

It checks two rules:

- **NeverStale**: a read returns at least every event that was there when it began. If this breaks, a page that reloads shows an older Session than before.
- **NothingHeld**: with no read running, no lease is left and the cache is back within its size. If this breaks, every large Session that was opened stays in memory until the Host restarts.

## When to run it

Run every check when a diff touches a function named in the description, and after a DSH upgrade:

```bash
node scripts/verify-tla.mjs session-log
pnpm exec vitest run packages/core/test/session-log-operations.property.test.ts packages/core/test/session-transcript-window.property.test.ts
```

The first checks the design. The second command runs the real code in random orders:

- `session-log-operations` uses DSH's real Session store and query engine over a slow store in memory. It also checks that a finished read never changes, and that an open Session is not copied.
- `session-transcript-window` checks that pages of any size add up to the whole transcript, and that a page describes only the tool calls it looks at.

For a longer run, set `SESSION_LOG_OPERATIONS_RUNS`, `SESSION_LOG_OPERATIONS_SEED` or `TRANSCRIPT_WINDOW_RUNS`.

- `SessionLog.cfg` is the real code. Every rule must hold.
- Each `SessionLogBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break.

## Reading a failure

TLC prints the steps that lead to the bad state. For NeverStale, compare the reader's `began` with its `events`, and find the append in between. For NothingHeld, find the reader that took the lease. Then decide:

- **A real bug in Tobs**: the lease is not released, or events are read after its release.
- **A change in DSH**: the random test fails after an upgrade but the model passes. Read `SessionObservationReader` in the new `dsh-session-query` and update the model.
- **A modeling error**: the model allows a step the code does not. Fix the model.

## Coverage

| Model | Code |
| --- | --- |
| Begin, Release | `readSessionLog` in [session-log.ts](../../../packages/core/src/sessions/session-log.ts) |
| Begin, Stat, Arrive, Prepare | `SessionObservationReader.read` in `@deepseek-ai/dsh-session-query` 0.2.2-rc.1 |
| Borrow, Evict | `preparedLease`, `store` and `evictPastCapacity` in the same class |
| Open, Append1, Save, Close | an Agent that works in the Session |

## Not covered

- Time. The model cannot see a slow read; the random test only checks that events are not copied.
- `native-timed-questions.ts`, which still uses DSH's `readSession` for stored Sessions.
- Forked Sessions, damaged logs, cancelled reads and a second process that writes the same log.
