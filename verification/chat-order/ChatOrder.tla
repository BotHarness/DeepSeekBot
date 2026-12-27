------------------------------ MODULE ChatOrder ------------------------------
(***************************************************************************)
(* Chats start in the order the last visit ended with (#6438).             *)
(*                                                                         *)
(* The Host owns the arrangement: pins, sections, hidden chats and the     *)
(* sort mode. The app draws saved chats before the Host answers, so it     *)
(* needs the last arrangement on the phone too. Layout 0 is "none".        *)
(*                                                                         *)
(* Code: packages/host-client/src/client-roster.ts                         *)
(*   Paint       `paintStoredChannels`, at launch.                         *)
(*   Answer      `reloadOnce` reads the Host and calls `keepLayout`.       *)
(*   Missed      the same, while the local store does not open.            *)
(*   Written     one write of the local store's queue ends.                *)
(*   Quit        the app closes. Writes already queued still end, as the   *)
(*               system closes the app after them.                          *)
(*                                                                         *)
(* Not modelled: an app killed before its last write ends. Then the next   *)
(* launch starts in an older order, as it does when the store stays shut   *)
(* until the app closes (`owed`).                                          *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
    SavesLayout,   \* the arrangement is written to the phone
    MarksAtQueue,  \* a write counts as saved when queued, not when it ends
    ForgetsMissed  \* a write the store could not take does not count as saved

VARIABLES
    host,     \* the Host's arrangement
    stored,   \* the arrangement on the phone
    queue,    \* writes that have not ended
    mark,     \* what the app believes is saved
    shown,    \* the arrangement on screen
    last,     \* the arrangement the last visit ended with
    owed,     \* the store took no write since it last failed to open
    phase     \* "closed", "launched" (first drawing) or "open"

vars == <<host, stored, queue, mark, shown, last, owed, phase>>

Layouts == 1..2
None == 0

TypeOK ==
    /\ host \in Layouts
    /\ {stored, mark, shown, last} \subseteq None..2
    /\ queue \in Seq(Layouts) /\ Len(queue) <= 3
    /\ owed \in BOOLEAN
    /\ phase \in {"closed", "launched", "open"}

Init ==
    /\ host \in Layouts
    /\ stored = None /\ queue = <<>> /\ mark = None
    /\ shown = None /\ last = None /\ owed = FALSE /\ phase = "closed"

Arrange ==
    /\ host' \in Layouts
    /\ UNCHANGED <<stored, queue, mark, shown, last, owed, phase>>

Paint ==
    /\ phase = "closed" /\ queue = <<>>
    /\ phase' = "launched"
    /\ shown' = stored /\ mark' = stored
    /\ UNCHANGED <<host, stored, queue, last, owed>>

Answer ==
    /\ phase # "closed" /\ Len(queue) < 3
    /\ phase' = "open"
    /\ shown' = host
    /\ IF SavesLayout /\ host # mark
       THEN /\ queue' = Append(queue, host)
            /\ mark' = IF MarksAtQueue THEN host ELSE mark
       ELSE UNCHANGED <<queue, mark>>
    /\ owed' = FALSE
    /\ UNCHANGED <<host, stored, last>>

Missed ==
    /\ phase # "closed" /\ host # mark
    /\ phase' = "open"
    /\ shown' = host
    /\ owed' = TRUE
    /\ mark' = IF ForgetsMissed THEN None ELSE host
    /\ UNCHANGED <<host, stored, queue, last>>

Written ==
    /\ queue # <<>>
    /\ stored' = Head(queue)
    /\ queue' = Tail(queue)
    /\ mark' = IF MarksAtQueue THEN mark ELSE Head(queue)
    /\ UNCHANGED <<host, shown, last, owed, phase>>

Quit ==
    /\ phase # "closed"
    /\ phase' = "closed"
    /\ last' = shown
    /\ UNCHANGED <<host, stored, queue, mark, shown, owed>>

Next == Arrange \/ Paint \/ Answer \/ Missed \/ Written \/ Quit

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: the chats change places a moment after launch, under    *)
(* the person's finger, though nothing changed on the Host.                *)
LaunchKeepsOrder == phase = "launched" /\ ~owed => shown = last
=============================================================================
