------------------------- MODULE AssignmentInbox -------------------------
(***************************************************************************)
(* How one Bot's Assignment Reports and Host lifecycle notices leave the   *)
(* Inbox (ADR-0077). verification/harvest covers messages; this model      *)
(* covers the rows that two separate rules read:                           *)
(*   Ready     `hasPendingAssignmentReport` in assignments/events.ts       *)
(*             decides whether to schedule another harvest.                *)
(*   Harvest   `collectInbox`, `coalesceInbox` and `onlyPairedLifecycle`   *)
(*             in activity/inbox-harvest.ts decide what a harvest settles. *)
(* If Ready is true for rows that Harvest leaves alone, the Host schedules *)
(* harvests forever (#6305).                                               *)
(*                                                                         *)
(* Each boolean constant is TRUE in the real code. FALSE removes that      *)
(* rule, so the broken configurations show what it buys.                   *)
(* The retry backoff in `recheckHarvest` is left out on purpose: it limits *)
(* the harm of a disagreement, and this model checks that there is none.   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Sessions,             \* Assignment Sessions
    MaxRows,
    Window,               \* rows one harvest reads (INBOX_WINDOW)
    FailureNeedsTurn,     \* a failure never counts as a completion notice (#6305)
    ReportsFillFirst,     \* completion notices take the window last
    CoveredNoticesSettle  \* a turn settles notices of its reports that the window left out

Kinds == {"report", "completion", "failure"}

VARIABLES
    rows,     \* Inbox rows in arrival order
    harvest,  \* "idle" or "queued"
    left      \* a turn settled a report and left its waiting notice behind

vars == <<rows, harvest, left>>

Ids == 1..Len(rows)
Pending == {i \in Ids : rows[i].state = "pending"}
Completions(S) == {i \in S : rows[i].kind = "completion"}
Max(S) == CHOOSE x \in S : \A y \in S : y <= x

Row == [kind : Kinds, session : Sessions, report : 0..MaxRows, state : {"pending", "handled"}]

TypeOK ==
    /\ rows \in Seq(Row)
    /\ Len(rows) <= MaxRows
    /\ harvest \in {"idle", "queued"}
    /\ left \in BOOLEAN

Init == rows = <<>> /\ harvest = "idle" /\ left = FALSE

-----------------------------------------------------------------------------
\* A completion notice never wakes the Bot on its own.
Ready(r) == \E i \in 1..Len(r) : r[i].state = "pending" /\ r[i].kind # "completion"

Arrive(kind, s, report) ==
    /\ Len(rows) < MaxRows
    /\ rows' = Append(rows, [kind |-> kind, session |-> s, report |-> report, state |-> "pending"])
    /\ harvest' = IF Ready(rows') THEN "queued" ELSE harvest
    /\ UNCHANGED left

Report(s) == Arrive("report", s, 0)
Failure(s) == Arrive("failure", s, 0)

\* `recordCompletedAssignment` writes one notice for a report that exists.
Completion(i) ==
    /\ i \in Ids
    /\ rows[i].kind = "report"
    /\ \A j \in Ids : rows[j].report # i
    /\ Arrive("completion", rows[i].session, i)

-----------------------------------------------------------------------------
\* `collectInbox`: the newest rows up to the window.
Before(i, j) ==
    IF ReportsFillFirst /\ (rows[i].kind = "completion") # (rows[j].kind = "completion")
    THEN rows[j].kind = "completion"
    ELSE i > j
Collected == {i \in Pending : Cardinality({j \in Pending : Before(j, i)}) < Window}

Unit(s) == {i \in Collected : rows[i].session = s}
Units == {s \in Sessions : Unit(s) # {}}

\* `coalesceInbox`: a completion notice joins the unit it finds. Any other row
\* becomes the unit's own row, except that a failure joins a report. Before
\* #6305 a later failure replaced the report.
OwnRow(s) ==
    LET others == Unit(s) \ Completions(Unit(s))
        reports == {i \in others : rows[i].kind = "report"}
        first == CHOOSE i \in Unit(s) : \A j \in Unit(s) : i <= j
    IN IF others = {} THEN first
       ELSE IF FailureNeedsTurn /\ reports # {} THEN Max(reports) ELSE Max(others)

\* `onlyPairedLifecycle`
OnlyCompletions(s) ==
    /\ rows[OwnRow(s)].kind # "report"
    /\ Completions(Unit(s)) # {}
    /\ FailureNeedsTurn => rows[OwnRow(s)].kind = "completion"

Settled(S) == [i \in Ids |-> IF i \in S THEN [rows[i] EXCEPT !.state = "handled"] ELSE rows[i]]

\* No unit needs the Bot: settle only notices whose report it already saw
\* (`settleSeenPairedNotices`). Otherwise one turn shows and settles the rows.
Skips == \A s \in Units : OnlyCompletions(s)
Covered == {i \in Completions(Pending) : rows[i].report \in Collected}
SettledNow ==
    IF Skips THEN {i \in Completions(Collected) : rows[rows[i].report].state = "handled"}
    ELSE Collected \union (IF CoveredNoticesSettle THEN Covered ELSE {})

\* One harvest and the readiness check in its `finally`.
Harvest ==
    /\ harvest = "queued"
    /\ rows' = Settled(SettledNow)
    /\ harvest' = IF Ready(rows') THEN "queued" ELSE "idle"
    /\ left' = (left \/ (~Skips /\ ~(Covered \subseteq SettledNow)))

Next ==
    \/ \E s \in Sessions : Report(s) \/ Failure(s)
    \/ \E i \in Ids : Completion(i)
    \/ Harvest

Spec == Init /\ [][Next]_vars /\ WF_vars(Harvest)

-----------------------------------------------------------------------------
(* The harvest always goes idle again. Harm if broken: the Host schedules  *)
(* harvests without end, holds one CPU core and the window goes blank.     *)
GoesIdle == []<>(harvest = "idle")

(* The turn that settles a report also settles its waiting completion      *)
(* notice, even when the notice did not fit in the window. Harm if broken: *)
(* the notice stays pending until something unrelated wakes the Bot.       *)
NoNoticeLeftBehind == ~left
=============================================================================
