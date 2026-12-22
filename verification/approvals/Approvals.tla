---------------------------- MODULE Approvals ----------------------------
(***************************************************************************)
(* One tool approval request, from the card to the tool call              *)
(* (docs/decisions/approvals.md, section 2).                               *)
(*                                                                         *)
(* A Bot asks, two Humans may answer, and meanwhile the turn can stop, the *)
(* working scope can change, a Human can lose the right to decide, and the *)
(* saved rule can be revoked.                                              *)
(*                                                                         *)
(* Code: packages/core/src/workspaces/tool-approval.ts                     *)
(*   Start        `decide` for Allow once on a call that needs preparation *)
(*                (`beforeApprove`, `prepare`); it holds `deciding`.       *)
(*   Fail         the preparation refuses or finds the request gone.       *)
(*   Record       `appendMessage` commits the decision; its last check     *)
(*                (`beforeCommit`) runs in the same step.                  *)
(*   Accept       the checks after the append, rule activation, settle.    *)
(*   Decide       every other answer: Record and Accept with no gap.       *)
(*   Stop         `closeSessions`, an abort signal or the 24 hour timer.   *)
(*   ChangeScope  the owner, Grant or working directory changes.           *)
(*   CancelInvalid  `cancelInvalid`, run by the next read of the requests. *)
(*   Run          the engine starts the tool through `executionGuard`.     *)
(*                                                                         *)
(* Each boolean constant is TRUE in the real code. FALSE removes that      *)
(* guard, so the broken configurations show what it buys.                 *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    Humans,
    MaxChanges,             \* times that the right to decide may change
    CommitChecksAuthority,  \* `beforeCommit` asks for the Human's authority
    CommitChecksPending,    \* `beforeCommit` asks whether the request still waits
    AppendIsOneStep,        \* no outside event between the commit and the checks after it
    RunChecksAgain,         \* `executionGuard` repeats the checks when the tool starts
    ScopeChangeCancels      \* a request from an old scope is cancelled

VARIABLES
    request,     \* "waiting", "allowed", "rejected" or "cancelled"
    deciding,    \* the Human whose answer is in progress, or "none"
    recorded,    \* the decisions in the Channel, as (Human, answer) pairs
    decider,     \* the Human whose decision was accepted, or "none"
    rule,        \* the standing rule: "none", "active" or "revoked"
    may,         \* Humans who may decide now
    scope,       \* the call's scope is still current
    stopped,     \* the turn stopped or the request timed out
    changes,
    ran,         \* the tool started
    falseRecord, \* a decision was recorded that nobody could make any more
    lateRun      \* the tool started without a live approval

vars == <<request, deciding, recorded, decider, rule, may, scope, stopped,
          changes, ran, falseRecord, lateRun>>

Answers == {"once", "always", "reject"}
None == "none"

TypeOK ==
    /\ request \in {"waiting", "allowed", "rejected", "cancelled"}
    /\ deciding \in [by : Humans \cup {None}, step : {"idle", "preparing", "committed"}]
    /\ recorded \subseteq (Humans \X Answers)
    /\ decider \in Humans \cup {None}
    /\ rule \in {"none", "active", "revoked"}
    /\ may \subseteq Humans
    /\ {scope, stopped, ran, falseRecord, lateRun} \subseteq BOOLEAN
    /\ changes \in 0..MaxChanges

Idle == [by |-> None, step |-> "idle"]

Init ==
    /\ request = "waiting"
    /\ deciding = Idle
    /\ recorded = {}
    /\ decider = None
    /\ rule = "none"
    /\ may = Humans
    /\ scope = TRUE
    /\ stopped = FALSE
    /\ changes = 0
    /\ ran = FALSE
    /\ falseRecord = FALSE
    /\ lateRun = FALSE

Live(h) == request = "waiting" /\ scope /\ h \in may

\* The checks at the start of `decide`, and `deciding`.
CanDecide(h) == Live(h) /\ deciding.step = "idle"

Start(h) ==
    /\ CanDecide(h)
    /\ deciding' = [by |-> h, step |-> "preparing"]
    /\ UNCHANGED <<request, recorded, decider, rule, may, scope, stopped,
                   changes, ran, falseRecord, lateRun>>

Outcome(a) == IF a = "reject" THEN "rejected" ELSE "allowed"

CommitAllows(h) ==
    /\ CommitChecksAuthority => h \in may
    /\ CommitChecksPending => request = "waiting" /\ scope

\* Preparation refused, or the last check did.
Fail(h) ==
    /\ deciding = [by |-> h, step |-> "preparing"]
    /\ deciding' = Idle
    /\ UNCHANGED <<request, recorded, decider, rule, may, scope, stopped,
                   changes, ran, falseRecord, lateRun>>

Record(h) ==
    /\ deciding = [by |-> h, step |-> "preparing"]
    /\ CommitAllows(h)
    /\ recorded' = recorded \cup {<<h, "once">>}
    /\ falseRecord' = (falseRecord \/ ~Live(h))
    /\ IF AppendIsOneStep
       THEN /\ deciding' = Idle
            /\ request' = IF request = "waiting" THEN "allowed" ELSE request
            /\ decider' = IF request = "waiting" THEN h ELSE decider
       ELSE /\ deciding' = [by |-> h, step |-> "committed"]
            /\ UNCHANGED <<request, decider>>
    /\ UNCHANGED <<rule, may, scope, stopped, changes, ran, lateRun>>

Accept(h) ==
    /\ deciding = [by |-> h, step |-> "committed"]
    /\ deciding' = Idle
    /\ request' = IF request # "waiting" THEN request
                  ELSE IF scope THEN "allowed" ELSE "cancelled"
    /\ decider' = IF request = "waiting" /\ scope THEN h ELSE decider
    /\ UNCHANGED <<recorded, rule, may, scope, stopped, changes, ran,
                   falseRecord, lateRun>>

Decide(h, a) ==
    /\ CanDecide(h)
    /\ recorded' = recorded \cup {<<h, a>>}
    /\ request' = Outcome(a)
    /\ decider' = h
    /\ rule' = IF a = "always" THEN "active" ELSE rule
    /\ UNCHANGED <<deciding, may, scope, stopped, changes, ran, falseRecord, lateRun>>

Stop ==
    /\ ~stopped
    /\ stopped' = TRUE
    /\ request' = IF request = "waiting" THEN "cancelled" ELSE request
    /\ UNCHANGED <<deciding, recorded, decider, rule, may, scope, changes, ran,
                   falseRecord, lateRun>>

ChangeScope ==
    /\ scope
    /\ scope' = FALSE
    /\ UNCHANGED <<request, deciding, recorded, decider, rule, may, stopped,
                   changes, ran, falseRecord, lateRun>>

CancelInvalid ==
    /\ ScopeChangeCancels
    /\ request = "waiting"
    /\ ~scope
    /\ request' = "cancelled"
    /\ UNCHANGED <<deciding, recorded, decider, rule, may, scope, stopped,
                   changes, ran, falseRecord, lateRun>>

ChangeAuthority(h) ==
    /\ changes < MaxChanges
    /\ changes' = changes + 1
    /\ may' = IF h \in may THEN may \ {h} ELSE may \cup {h}
    /\ UNCHANGED <<request, deciding, recorded, decider, rule, scope, stopped,
                   ran, falseRecord, lateRun>>

RevokeRule ==
    /\ rule = "active"
    /\ rule' = "revoked"
    /\ UNCHANGED <<request, deciding, recorded, decider, may, scope, stopped,
                   changes, ran, falseRecord, lateRun>>

MayRun == scope /\ decider \in may /\ rule # "revoked"

Run ==
    /\ request = "allowed"
    /\ ~ran
    /\ RunChecksAgain => MayRun
    /\ ran' = TRUE
    /\ lateRun' = ~MayRun
    /\ UNCHANGED <<request, deciding, recorded, decider, rule, may, scope,
                   stopped, changes, falseRecord>>

Next ==
    \/ \E h \in Humans :
        \/ Start(h) \/ Fail(h) \/ Record(h) \/ Accept(h) \/ ChangeAuthority(h)
        \/ \E a \in Answers : Decide(h, a)
    \/ Stop \/ ChangeScope \/ CancelInvalid \/ RevokeRule \/ Run

Spec ==
    /\ Init /\ [][Next]_vars
    /\ WF_vars(CancelInvalid)
    /\ \A h \in Humans : WF_vars(Accept(h))

-----------------------------------------------------------------------------
(* A decision is recorded only while the request waits, its scope is       *)
(* current and the Human may decide. Harm if broken: the Channel says that *)
(* somebody approved a call that they could no longer approve.             *)
RecordIsLive == ~falseRecord

(* The Channel holds one decision when the request was answered and none   *)
(* when it was not, and both say the same. Harm if broken: the card reads  *)
(* "Allowed" for a call that the Bot was told is cancelled.                *)
RecordMatchesOutcome ==
    deciding.step # "committed" =>
        IF request \in {"allowed", "rejected"}
        THEN \E a \in Answers :
                recorded = {<<decider, a>>} /\ Outcome(a) = request
        ELSE recorded = {}

(* A standing rule is active only after a Human answered Always allow.     *)
(* Harm if broken: later calls run without anybody having allowed them.    *)
RuleWasApproved == rule = "active" => \E h \in Humans : <<h, "always">> \in recorded

(* The tool starts only while its approval still holds. Harm if broken: a  *)
(* call runs after the rule, the Grant or the Human's right was taken back. *)
RunsWhileApproved == ~lateRun

(* A request whose scope is gone stops waiting. Harm if broken: the Bot's  *)
(* turn hangs on a card that nobody can answer.                            *)
EndedStopsWaiting == ~scope ~> request # "waiting"
=============================================================================
