---
name: verify-permission-notice
description: Model-check that the Host tells the owner once, and only when it is true, that a Bot chat Session's permission mode was changed and restored, with TLA+. Use when a change touches mountPermissionTracking or admitSession in features/workspaces/plugin.ts, alignOrchestratorPermission or admitBotSession in grant-execution.ts, or verification/permission-notice/.
---

# Verify the permission notice

The Host puts a Bot's chat Session back to the mode of its **Full access** switch and tells the owner in the DM ([ADR-0205](../../../docs/decisions/sessions.md#adr-0205)). `verification/permission-notice/PermissionNotice.tla` checks every order of switch changes, outside changes, steps, Agent setups, failed saves and one Host restart for two Sessions. The random test uses two Sessions of one Bot and one of another.

It checks three rules:

- **OneNoticePerRun**: one Session gets at most one notice in one Host run. If this breaks, the DM fills with the same message ([#6424](https://github.com/BotHarness/DeepSeekBot/issues/6424)).
- **NoFalseNotice**: a notice is sent only after somebody changed the Session outside the Bot's settings. If this breaks, the owner is blamed for using the switch.
- **NoSilentRestore**: a restored change is told, or was told before in this run. When the notice could not be saved, the next admission starts another save; the model does not check that this one succeeds. If this breaks, the mode somebody chose goes back without a word ([#6433](https://github.com/BotHarness/DeepSeekBot/issues/6433)).

## When to run it

Run both checks when a diff touches a function named in the description:

```bash
node scripts/verify-tla.mjs permission-notice
pnpm exec vitest run packages/core/test/orchestrator-permission-operations.property.test.ts
```

The first checks the design. The second drives the real code with real DSH Sessions, sandbox policy and approval policy, in random orders. For a longer run, set `PERMISSION_OPERATIONS_RUNS` and `PERMISSION_OPERATIONS_SEED`.

- `PermissionNotice.cfg` is the real code. Every rule must hold.
- Each `PermissionNoticeBroken*.cfg` turns one rule of the code off. Its `\* expect:` line names the check that must break.

## Reading a failure

TLC prints the steps that lead to the bad state. Compare `wrote` (what the Host left in the Session) with `applied` (what the Host recorded). Then decide:

- **A real bug**: the code allows that order. Report it in the code's words, and do not weaken the rule.
- **A modeling error**: the model allows a step the code does not. Fix the model.

The property test prints the shortest failing list of operations, which can go straight into `orchestrator-permission-notice.test.ts`.

## Coverage

| Model | Code |
| --- | --- |
| Align | `admitSession` in [workspaces/plugin.ts](../../../packages/core/src/features/workspaces/plugin.ts), which calls `alignOrchestratorPermission` in [grant-execution.ts](../../../packages/core/src/workspaces/grant-execution.ts) |
| Step | `mountPreStep` in [sessions/plugin.ts](../../../packages/core/src/features/sessions/plugin.ts) |
| Setup | `admitSession` of `createHostAgentAdapter` in [personabots/plugin.ts](../../../packages/core/src/features/personabots/plugin.ts) |
| SaveOk, SaveFails | `tellOwner` and the `catch` in `recordOrchestratorPermission` |
| Restart | the `ctx.effect` that clears both records |

A new caller of `admitBotSession` that skips `admitSession` brings #6433 back. Neither check can see it, so search for callers.

## Not covered

- A change made together with a switch change. The Host corrects it silently on purpose.
- Bots owned by another Team member, whose turn is refused, and Assignment and Subagent modes.
- The client link that replaces DSH's permission picker.
