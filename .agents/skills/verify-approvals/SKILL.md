---
name: verify-approvals
description: Check a tool approval request from its card to the tool call (one live decision, a record that matches the outcome, no run after the approval is taken back) with TLA+ and random operations. Use when a change touches ask, decide, executionGuard, cancelInvalid or closeSessions in packages/core/src/workspaces/tool-approval.ts, appendMessage in packages/core/src/channels/sqlite-store.append.ts, or verification/approvals/.
---

# Verify tool approvals

While a Human answers an approval card, the turn can stop, the Bot's working scope can change, the Human can lose the right to decide and a saved rule can be revoked. `verification/approvals/Approvals.tla` checks every order of these steps for one request and two Humans ([approvals, section 2](../../../docs/decisions/approvals.md#adr-0239)).

It checks five rules:

- **RecordIsLive**: a decision is recorded only while the request waits, its scope is current and the Human may decide ([#6331](https://github.com/BotHarness/DeepSeekBot/issues/6331)). If this breaks, the Channel says somebody approved a call they could no longer approve.
- **RecordMatchesOutcome**: the Channel holds one decision for an answered request and none for a cancelled one. If this breaks, the card reads "Allowed" for a call the Bot was told is cancelled.
- **RuleWasApproved**: a standing rule is active only after an Always allow answer.
- **RunsWhileApproved**: the tool starts only while its approval still holds.
- **EndedStopsWaiting** (a liveness property, checked under weak fairness): a request whose scope is gone stops waiting. If this breaks, the turn hangs on a card nobody can answer.

## When to run it

Run both checks when a diff touches a function named in the description:

```bash
node scripts/verify-tla.mjs approvals
pnpm exec vitest run packages/core/test/tool-approval-operations.property.test.ts packages/core/test/channel-append-guard.test.ts
```

The first checks the design. The property test drives the real approval broker, Channel store and rule store, so it also catches code that no longer matches the model. For a longer run, set `APPROVAL_OPERATIONS_RUNS`, `APPROVAL_OPERATIONS_SEED` and `APPROVAL_OPERATIONS_LIMIT_MS`. A run that hits its time limit fails.

- `Approvals.cfg` is the real code. Every rule must hold.
- Each `ApprovalsBroken*.cfg` turns one guard off. Its `\* expect:` line names the rule that must break.

The model joins the last check, the record and the settled request into one step. The code does the same: `beforeCommit` holds every check, and the Channel store calls `onAppended`, which settles the request, before the append returns. `ApprovalsBrokenAppend.cfg` shows what a gap would cost: a stop in it leaves "Allowed" in the Channel for a cancelled request. `onAppended` rechecks only a Shell escalation's admission, because a Channel listener can take it back during the commit; that call is refused even though the decision is recorded. Put every other check in `beforeCommit`.

## Reading a failure

TLC prints the steps that lead to the bad state. Name the step that changed `request`, `may` or `scope` while `deciding` was in progress. Then decide:

- **A real bug**: the code allows that order. Report it in the code's words, and do not weaken the rule.
- **A modeling error**: the model allows a step the code does not. Fix the model.

The property test prints the shortest failing list of operations, which can go into its `examples`.

## Coverage

| Model | Code |
| --- | --- |
| Start, Fail | `decide` up to `beforeApprove` and `prepare` in [tool-approval.ts](../../../packages/core/src/workspaces/tool-approval.ts) |
| Record | the `appendMessage` call in `decide`, and `appendMessage` in [sqlite-store.append.ts](../../../packages/core/src/channels/sqlite-store.append.ts) |
| Accept | the `onAppended` callback in `decide` |
| Decide | `decide` for an answer without preparation |
| Stop | `closeSessions`, the abort signal and the 24 hour timer |
| CancelInvalid | `cancelInvalid` |
| Run | `executionGuard` |

## Not covered

- Full Access, the Reviewer and a call answered by a saved rule before a card exists.
- Shell prefix and connector rules, which save their rule and the decision in one transaction.
- Decisions from external IM reviewers, whose authority is checked through `external.authorized`.
- A Host restart, which drops every waiting request.
