------------------------------ MODULE TextUndo ------------------------------
(***************************************************************************)
(* Undo in an iOS text input never uses a range outside the text (#6443).  *)
(*                                                                         *)
(* A text is modelled by its length. An undo step keeps the length the     *)
(* text must have when the step runs, and the length it puts back. UIKit   *)
(* throws, and the app closes, when a step finds another length.           *)
(*                                                                         *)
(* Code: patches/react-native@0.88.1.patch                                 *)
(*   Edit        the person types, or Writing Tools rewrites the text.     *)
(*               UIKit opens an undo group for this run loop turn.         *)
(*   Hold        Writing Tools opens a group and keeps it over turns.      *)
(*   AppSets     `setAttributedText` in RCTUITextView and RCTUITextField.  *)
(*               With no open group UIKit forgets every step. With one it  *)
(*               does not. `RCTKeepUndoRangesValid` closes the group of    *)
(*               this turn, so UIKit forgets the steps. In a held group it *)
(*               replaces the text as an edit, which adds a step.          *)
(*   Echo        React Native sends typed text back to the input. UIKit    *)
(*               forgets every step when it is set again (#6445), so       *)
(*               `_textOf:equals:` skips a text that is the same.          *)
(*   Close       the turn ends, or Writing Tools closes its group. UIKit   *)
(*               throws when that group was closed by somebody else.       *)
(*   Undo, Redo  the person presses undo or redo.                          *)
(*   Leave       the screen closes and its input is used by a new screen.  *)
(*               `shouldBeRecycled` is NO, so the new one starts empty.    *)
(*                                                                         *)
(* Measured on iOS 27.2: UIKit forgets the steps only with no open group.  *)
(* Not modelled: the app changing the text while undo or redo runs, and    *)
(* UIKit's own faults when one turn holds several edits of one text.       *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
    AddsStep,     \* a text the app sets in a held group is an undo step
    OwnGroup,     \* the app closes only the group UIKit opened in this turn
    SkipsSame,    \* a text that comes back unchanged is not set again
    NewInput      \* a closed screen does not give its input to another one

VARIABLES
    text,     \* length of the text
    undo,     \* steps, newest first
    redo,
    group,    \* the open undo group: "none", "turn" or "held"
    holds,    \* Writing Tools will close a group
    screen,   \* which screen shows the input
    thrown,   \* a step found a text it does not fit
    lost      \* steps are gone although only the person changed the text

vars == <<text, undo, redo, group, holds, screen, thrown, lost>>

Lengths == 0..2
Step(from, to, by) == [needs |-> to, puts |-> from, by |-> by]
Push(step, steps) == <<step>> \o steps

Init ==
    /\ text = 0 /\ undo = <<>> /\ redo = <<>>
    /\ group = "none" /\ holds = FALSE /\ screen = 1 /\ thrown = FALSE
    /\ lost = FALSE

Edit(n) ==
    /\ Len(undo) < 3 /\ ~thrown
    /\ text' = n
    /\ undo' = Push(Step(text, n, screen), undo)
    /\ redo' = <<>>
    /\ group' = IF group = "none" THEN "turn" ELSE group
    /\ UNCHANGED <<holds, screen, thrown>>

Hold ==
    /\ group = "none" /\ ~holds /\ ~thrown
    /\ group' = "held" /\ holds' = TRUE
    /\ UNCHANGED <<text, undo, redo, screen, thrown>>

AppSets(n) ==
    /\ n # text /\ ~thrown
    /\ text' = n
    /\ IF group = "none" \/ group = "turn" \/ ~OwnGroup
       THEN undo' = <<>> /\ redo' = <<>> /\ group' = "none"
       ELSE /\ group' = group
            /\ IF AddsStep
               THEN /\ Len(undo) < 3
                    /\ undo' = Push(Step(text, n, screen), undo)
                    /\ redo' = <<>>
               ELSE UNCHANGED <<undo, redo>>
    /\ UNCHANGED <<holds, screen, thrown>>

Echo ==
    /\ undo # <<>> /\ group # "held" /\ ~thrown
    /\ IF SkipsSame
       THEN UNCHANGED <<undo, redo, lost>>
       ELSE undo' = <<>> /\ redo' = <<>> /\ lost' = TRUE
    /\ UNCHANGED <<text, group, holds, screen, thrown>>

Close ==
    /\ group = "turn" \/ holds
    /\ ~thrown
    /\ thrown' = (holds /\ group = "none")
    /\ group' = "none" /\ holds' = FALSE
    /\ UNCHANGED <<text, undo, redo, screen>>

Undo ==
    /\ undo # <<>> /\ ~holds /\ ~thrown
    /\ LET step == Head(undo) IN
       IF step.needs # text
       THEN thrown' = TRUE /\ UNCHANGED <<text, undo, redo, group, holds, screen>>
       ELSE /\ text' = step.puts
            /\ undo' = Tail(undo) /\ redo' = Push(step, redo)
            /\ group' = "none" /\ UNCHANGED <<holds, screen, thrown>>

Redo ==
    /\ redo # <<>> /\ group = "none" /\ ~holds /\ ~thrown
    /\ LET step == Head(redo) IN
       IF step.puts # text
       THEN thrown' = TRUE /\ UNCHANGED <<text, undo, redo, group, holds, screen>>
       ELSE /\ text' = step.needs
            /\ redo' = Tail(redo) /\ undo' = Push(step, undo)
            /\ UNCHANGED <<group, holds, screen, thrown>>

Leave ==
    /\ screen = 1 /\ ~thrown
    /\ screen' = 2 /\ thrown' = FALSE /\ holds' = FALSE
    /\ IF NewInput \/ group = "none"
       THEN text' = 0 /\ undo' = <<>> /\ redo' = <<>> /\ group' = "none"
       ELSE /\ text' = 0 /\ group' = "none" /\ redo' = <<>>
            /\ undo' = Push(Step(text, 0, screen), undo)

Next ==
    \/ Echo
    \/ /\ \/ \E n \in Lengths : Edit(n) \/ AppSets(n)
          \/ Hold \/ Close \/ Undo \/ Redo \/ Leave
       /\ UNCHANGED lost

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: the app closes when the person presses undo, or when    *)
(* Writing Tools finishes.                                                 *)
UndoFits == ~thrown

(* Harm if broken: undo shows text that was written on another screen.     *)
OwnText == \A i \in DOMAIN undo : undo[i].by = screen

(* Harm if broken: undo stops before the text the person started with.     *)
KeepsSteps == ~lost

TypeOK == text \in Lengths /\ screen \in 1..2 /\ Len(undo) <= 4 /\ Len(redo) <= 4
=============================================================================
