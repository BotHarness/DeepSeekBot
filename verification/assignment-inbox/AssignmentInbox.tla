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
    RepairLeavesInbox,    \* a row a turn may have acted on is never collected again (#6329)
    ReportsFillFirst,     \* completion notices take the window last
    CoveredNoticesSettle  \* a turn settles notices of its reports that the window left out

Kinds == {"report", "completion", "failure"}

VARIABLES
    rows,     \* Inbox rows in arrival order
    harvest,  \* "idle" or "queued"
    left,     \* a turn settled a report and left its waiting notice behind
    repeated  \* a turn showed a row that an earlier turn may have acted on

vars == <<rows, harvest, left, repeated>>

Ids == 1..Len(rows)
Pending == {i \in Ids : rows[i].state \in {"pending", "retryable"}}
Repair == {i \in Ids : rows[i].state = "needs-repair"}
Completions(S) == {i \in S : rows[i].kind = "completion"}
Max(S) == CHOOSE x \in S : \A y \in S : y <= x

Row == [kind : Kinds, session : Sessions, report : 0..MaxRows, state : {"pending", "retryable", "needs-repair", "handled"}]

TypeOK ==
    /\ rows \in Seq(Row)
    /\ Len(rows) <= MaxRows
    /\ harvest \in {"idle", "queued"}
    /\ left \in BOOLEAN
    /\ repeated \in BOOLEAN

Init == rows = <<>> /\ harvest = "idle" /\ left = FALSE /\ repeated = FALSE

-----------------------------------------------------------------------------
\* A completion notice never wakes the Bot on its own. A retryable row waits
\* for another arrival (`attempt_state = 'pending'` in the query).
Ready(r) == \E i \in 1..Len(r) : r[i].state = "pending" /\ r[i].kind # "completion"

\* Sessions are interchangeable, so the first row always names the same one.
Arrive(kind, s, report) ==
    /\ Len(rows) < MaxRows
    /\ rows = <<>> => s = CHOOSE first \in Sessions : TRUE
    /\ rows' = Append(rows, [kind |-> kind, session |-> s, report |-> report, state |-> "pending"])
    /\ harvest' = IF Ready(rows') THEN "queued" ELSE harvest
    /\ UNCHANGED <<left, repeated>>

Report(s) == Arrive("report", s, 0)
Failure(s) == Arrive("failure", s, 0)

\* `recordCompletedAssignment` writes one notice for a report that exists.
Completion(i) ==
    /\ i \in Ids
    /\ rows[i].kind = "report"
    /\ \A j \in Ids : rows[j].report # i
    /\ Arrive("completion", rows[i].session, i)

-----------------------------------------------------------------------------
\* `collectInbox`: the newest rows up to the window. A failed turn clears
\* `observed_at`, so the admission state alone keeps a repair row out.
Collectable == IF RepairLeavesInbox THEN Pending ELSE Pending \union Repair
Before(i, j) ==
    IF ReportsFillFirst /\ (rows[i].kind = "completion") # (rows[j].kind = "completion")
    THEN rows[j].kind = "completion"
    ELSE i > j
Collected == {i \in Collectable : Cardinality({j \in Collectable : Before(j, i)}) < Window}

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

Moved(S, state) == [i \in Ids |-> IF i \in S THEN [rows[i] EXCEPT !.state = state] ELSE rows[i]]

\* No unit needs the Bot: settle only notices whose report it already saw
\* (`settleSeenPairedNotices`). Otherwise one turn shows and settles the rows.
Skips == \A s \in Units : OnlyCompletions(s)
Covered == {i \in Completions(Pending) : rows[i].report \in Collected}
SettledNow ==
    IF Skips THEN {i \in Completions(Collected) : rows[rows[i].report].state = "handled"}
    ELSE Collected \union (IF CoveredNoticesSettle THEN Covered ELSE {})

\* `markReportsHandled` only settles a row that is running.
Harvest ==
    /\ harvest = "queued"
    /\ rows' = Moved(SettledNow \ Repair, "handled")
    /\ harvest' = IF Ready(rows') THEN "queued" ELSE "idle"
    /\ left' = (left \/ (~Skips /\ ~(Covered \subseteq SettledNow)))
    /\ repeated' = (repeated \/ (~Skips /\ Collected \cap Repair # {}))

\* The turn fails or the Human stops it (`setObserved(..., null)`): its rows
\* are retryable before the first side effect and need repair after it.
Fail(sideEffect) ==
    /\ harvest = "queued"
    /\ ~Skips
    /\ rows' = Moved(Collected \ Repair, IF sideEffect THEN "needs-repair" ELSE "retryable")
    /\ harvest' = IF Ready(rows') THEN "queued" ELSE "idle"
    /\ repeated' = (repeated \/ Collected \cap Repair # {})
    /\ UNCHANGED left

Next ==
    \/ \E s \in Sessions : Report(s) \/ Failure(s)
    \/ \E i \in Ids : Completion(i)
    \/ Harvest
    \/ \E sideEffect \in BOOLEAN : Fail(sideEffect)

Spec == Init /\ [][Next]_vars /\ WF_vars(Harvest)

-----------------------------------------------------------------------------
(* The harvest always goes idle again. Harm if broken: the Host schedules  *)
(* harvests without end, holds one CPU core and the window goes blank.     *)
GoesIdle == []<>(harvest = "idle")

(* The turn that settles a report also settles its waiting completion      *)
(* notice, even when the notice did not fit in the window. Harm if broken: *)
(* the notice stays pending until something unrelated wakes the Bot.       *)
NoNoticeLeftBehind == ~left

(* A row that a failed or stopped turn may have acted on is not shown      *)
(* again. Harm if broken: every later turn gets the same report, and the   *)
(* Bot can send the same reply or start the same work twice.               *)
NoRepeatAfterSideEffect == ~repeated
=============================================================================
