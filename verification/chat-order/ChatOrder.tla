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
(*   Written     one write of the local store's queue ends.                *)
(*   Quit        the app closes. Writes already queued still end, as the   *)
(*               system closes the app after them.                          *)
(*                                                                         *)
(* Not modelled: an app killed before its last write ends, or a write that *)
(* fails. Then the next launch starts in an older order.                   *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
    SavesLayout,   \* the arrangement is written to the phone
    MarksAtQueue   \* a write counts as saved when queued, not when it ends

VARIABLES
    host,     \* the Host's arrangement
    stored,   \* the arrangement on the phone
    queue,    \* writes that have not ended
    mark,     \* what the app believes is saved
    shown,    \* the arrangement on screen
    last,     \* the arrangement the last visit ended with
    phase     \* "closed", "launched" (first drawing) or "open"

vars == <<host, stored, queue, mark, shown, last, phase>>

Layouts == 1..2
None == 0

TypeOK ==
    /\ host \in Layouts
    /\ {stored, mark, shown, last} \subseteq None..2
    /\ queue \in Seq(Layouts) /\ Len(queue) <= 3
    /\ phase \in {"closed", "launched", "open"}

Init ==
    /\ host \in Layouts
    /\ stored = None /\ queue = <<>> /\ mark = None
    /\ shown = None /\ last = None /\ phase = "closed"

Arrange ==
    /\ host' \in Layouts
    /\ UNCHANGED <<stored, queue, mark, shown, last, phase>>

Paint ==
    /\ phase = "closed" /\ queue = <<>>
    /\ phase' = "launched"
    /\ shown' = stored /\ mark' = stored
    /\ UNCHANGED <<host, stored, queue, last>>

Answer ==
    /\ phase # "closed" /\ Len(queue) < 3
    /\ phase' = "open"
    /\ shown' = host
    /\ IF SavesLayout /\ host # mark
       THEN /\ queue' = Append(queue, host)
            /\ mark' = IF MarksAtQueue THEN host ELSE mark
       ELSE UNCHANGED <<queue, mark>>
    /\ UNCHANGED <<host, stored, last>>

Written ==
    /\ queue # <<>>
    /\ stored' = Head(queue)
    /\ queue' = Tail(queue)
    /\ mark' = IF MarksAtQueue THEN mark ELSE Head(queue)
    /\ UNCHANGED <<host, shown, last, phase>>

Quit ==
    /\ phase # "closed"
    /\ phase' = "closed"
    /\ last' = shown
    /\ UNCHANGED <<host, stored, queue, mark, shown>>

Next == Arrange \/ Paint \/ Answer \/ Written \/ Quit

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: the chats change places a moment after launch, under    *)
(* the person's finger, though nothing changed on the Host.                *)
LaunchKeepsOrder == phase = "launched" => shown = last
=============================================================================
