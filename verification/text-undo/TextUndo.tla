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
(*               UIKit opens an undo group.                                *)
(*   AppSets     `setAttributedText` in RCTUITextView and RCTUITextField.  *)
(*               With no open group UIKit forgets every step. With one it  *)
(*               does not, so `RCTKeepUndoRangesValid` replaces the text   *)
(*               as an edit, which adds a step.                            *)
(*   Close       the undo group ends.                                      *)
(*   Undo, Redo  the person presses undo or redo.                          *)
(*   Leave       the screen closes and its input is used by a new screen.  *)
(*               `shouldBeRecycled` is NO, so the new one starts empty.    *)
(*                                                                         *)
(* Measured on iOS 27.2: UIKit forgets the steps only with no open group.  *)
(* Not modelled: the app changing the text while undo or redo runs.        *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
    AddsStep,     \* a text the app sets in an open group is an undo step
    NewInput      \* a closed screen does not give its input to another one

VARIABLES
    text,     \* length of the text
    undo,     \* steps, newest first
    redo,
    group,    \* an undo group is open
    screen,   \* which screen shows the input
    thrown    \* a step found a text it does not fit

vars == <<text, undo, redo, group, screen, thrown>>

Lengths == 0..2
Step(from, to, by) == [needs |-> to, puts |-> from, by |-> by]
Push(step, steps) == <<step>> \o steps

Init ==
    /\ text = 0 /\ undo = <<>> /\ redo = <<>>
    /\ group = FALSE /\ screen = 1 /\ thrown = FALSE

Edit(n) ==
    /\ Len(undo) < 3 /\ ~thrown
    /\ text' = n
    /\ undo' = Push(Step(text, n, screen), undo)
    /\ redo' = <<>> /\ group' = TRUE
    /\ UNCHANGED <<screen, thrown>>

AppSets(n) ==
    /\ n # text /\ ~thrown
    /\ text' = n
    /\ IF ~group
       THEN undo' = <<>> /\ redo' = <<>>
       ELSE IF AddsStep
            THEN /\ Len(undo) < 3
                 /\ undo' = Push(Step(text, n, screen), undo)
                 /\ redo' = <<>>
            ELSE UNCHANGED <<undo, redo>>
    /\ UNCHANGED <<group, screen, thrown>>

Close == group /\ group' = FALSE /\ UNCHANGED <<text, undo, redo, screen, thrown>>

Undo ==
    /\ undo # <<>> /\ ~thrown
    /\ LET step == Head(undo) IN
       IF step.needs # text
       THEN thrown' = TRUE /\ UNCHANGED <<text, undo, redo, group, screen>>
       ELSE /\ text' = step.puts
            /\ undo' = Tail(undo) /\ redo' = Push(step, redo)
            /\ group' = FALSE /\ UNCHANGED <<screen, thrown>>

Redo ==
    /\ redo # <<>> /\ ~group /\ ~thrown
    /\ LET step == Head(redo) IN
       IF step.puts # text
       THEN thrown' = TRUE /\ UNCHANGED <<text, undo, redo, group, screen>>
       ELSE /\ text' = step.needs
            /\ redo' = Tail(redo) /\ undo' = Push(step, undo)
            /\ UNCHANGED <<group, screen, thrown>>

Leave ==
    /\ screen = 1 /\ ~thrown
    /\ screen' = 2 /\ thrown' = FALSE
    /\ IF NewInput \/ ~group
       THEN text' = 0 /\ undo' = <<>> /\ redo' = <<>> /\ group' = FALSE
       ELSE /\ text' = 0 /\ group' = FALSE /\ redo' = <<>>
            /\ undo' = Push(Step(text, 0, screen), undo)

Next ==
    \/ \E n \in Lengths : Edit(n) \/ AppSets(n)
    \/ Close \/ Undo \/ Redo \/ Leave

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: the app closes when the person presses undo.            *)
UndoFits == ~thrown

(* Harm if broken: undo shows text that was written on another screen.     *)
OwnText == \A i \in DOMAIN undo : undo[i].by = screen

TypeOK == text \in Lengths /\ screen \in 1..2 /\ Len(undo) <= 4 /\ Len(redo) <= 4
=============================================================================
