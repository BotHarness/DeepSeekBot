---
name: verify-data-reset
description: Model-check that "Clear all BotHarness data" clears once, never deletes data made afterwards, and stays pending while the old database is still there, with TLA+. Use when a change touches packages/core/src/data-reset/reset.ts, createReset in features/profile-storage/plugin.ts, the order of profileStartup in plugin.ts, or verification/data-reset/.
---

# Verify the data reset

The owner accepts a reset once. A marker file, `$DSH_HOME/botharness-reset.json`, then makes the Host delete the data when it exits and again when it starts. A marker that outlives the reset deletes everything at every start, new data included ([#6466](https://github.com/BotHarness/DeepSeekBot/issues/6466)). `verification/data-reset/DataReset.tla` checks every order of saving, accepting, locking, exiting, starting and stopping halfway.

It checks four rules:

- **NoNewDataCleared**: a reset never deletes data made after the owner accepted it.
- **ClearedOrPending**: the database that the owner asked to clear is gone, or the marker is still there.
- **FinishedWhenCleared**: a start that deleted the database leaves no marker, whatever else is left.
- **DatabaseNotShielded**: another file that cannot be deleted does not keep the database.

## When to run it

```bash
node scripts/verify-tla.mjs data-reset
pnpm exec vitest run packages/core/test/data-reset.test.ts packages/core/test/data-reset-operations.property.test.ts
```

`data-reset-operations` runs the real code in random orders on real files, and makes the deletion of locked files fail as Windows does. Set `DATA_RESET_OPERATIONS_RUNS` for a longer run.

- `DataReset.cfg` is the real code. Every rule must hold.
- Each `DataResetBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break. `DataResetBrokenLoop.cfg` turns off two and shows the original bug.

## Coverage

| Model | Code |
| --- | --- |
| Accept | `confirm` in [reset.ts](../../../packages/core/src/data-reset/reset.ts) |
| ClearDatabase, ClearOther | `removeKeeping` |
| Settle | the marker decision in `applyPendingDataReset`, and `stopWhilePending` |
| Exit, Start | `onExit` in `confirm`, and `profileStartup` in the profile-storage feature |

## Not covered

- What the Host saves by itself between its start and the moment it is ready. While a reset is pending, that is cleared with the rest.
- Two Hosts that share one `DSH_HOME`.
- A marker file that cannot be deleted. The start then fails before new data is made.
