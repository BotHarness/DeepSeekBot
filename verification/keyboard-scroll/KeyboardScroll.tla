--------------------------- MODULE KeyboardScroll ---------------------------
(***************************************************************************)
(* A list keeps its place when a keyboard event moves nothing (#6436).     *)
(*                                                                         *)
(* An open keyboard adds space below the list. When it closes, the code    *)
(* scrolls back so that none of that space stays on screen. iOS also sends *)
(* a hide with no show before it, when the app returns to the foreground.  *)
(*                                                                         *)
(* Offsets: Top is the rest position below a header that iOS insets. The   *)
(* code can scroll to 0 at the lowest, and at 0 the first row is under the *)
(* header. `room` is what iOS reserves for the tab bar.                    *)
(*                                                                         *)
(* Code: `KeyboardAwareScrollView` in the patched                          *)
(* patches/react-native-keyboard-controller@1.22.7.patch                   *)
(*   Show, Hide       `onStart` with a height, then with 0.                *)
(*   LoneHide         `onStart` with 0 while `keyboardHeight` is 0.        *)
(*   GiveBack         `removeGhostPadding`.                                *)
(*   Drag             a scroll event. Only these update the known size.    *)
(*   Load             rows arrive while the list rests at the top.         *)
(*                                                                         *)
(* Not modelled: a list shorter than the screen that is scrolled while the *)
(* keyboard is open, and rows that arrive while the list is scrolled.      *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
    IgnoresLoneHide,  \* a hide without a show moves nothing
    KeepsTop,         \* a list at its top is not scrolled back
    GivesBack         \* closing the keyboard takes its space back

VARIABLES
    offset,   \* where the list is
    end,      \* content height minus screen height
    known,    \* `end` as of the last scroll event
    open,     \* the keyboard is open
    covered,  \* the code moved a list at its top under the header
    jumped    \* a hide without a show moved the list

vars == <<offset, end, known, open, covered, jumped>>

Top == -1
Ends == {-2, 2}
Room == 1
Keyboard == 2

Max(a, b) == IF a > b THEN a ELSE b
Last(keyboardSpace) == IF end < 0 THEN Top ELSE end + Room + keyboardSpace

TypeOK ==
    /\ offset \in Top..5
    /\ end \in Ends /\ known \in {-2, 0, 2}
    /\ {open, covered, jumped} \subseteq BOOLEAN

Init ==
    /\ offset = Top /\ end \in Ends /\ known \in {-2, 0, 2}
    /\ open = FALSE /\ covered = FALSE /\ jumped = FALSE

Load ==
    /\ offset = Top
    /\ end' \in Ends
    /\ UNCHANGED <<offset, known, open, covered, jumped>>

Drag ==
    /\ offset' \in Top..Last(IF open THEN Keyboard ELSE 0)
    /\ known' = end
    /\ UNCHANGED <<end, open, covered, jumped>>

Show ==
    /\ ~open
    /\ open' = TRUE
    /\ UNCHANGED <<offset, end, known, covered, jumped>>

GiveBack ==
    /\ offset' = IF GivesBack /\ offset > known /\ (KeepsTop => offset > 0)
                 THEN Max(known, 0)
                 ELSE offset
    /\ covered' = (covered \/ (offset = Top /\ offset' # Top))

Hide ==
    /\ open
    /\ open' = FALSE
    /\ GiveBack
    /\ UNCHANGED <<end, known, jumped>>

LoneHide ==
    /\ ~open
    /\ IF IgnoresLoneHide THEN UNCHANGED <<offset, covered>> ELSE GiveBack
    /\ jumped' = (jumped \/ offset' # offset)
    /\ UNCHANGED <<end, known, open>>

Next == Load \/ Drag \/ Show \/ Hide \/ LoneHide

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: the first row is under the header.                      *)
FirstRowIsClear == ~covered

(* Harm if broken: returning to the app moves the list.                    *)
ReturnKeepsPlace == ~jumped

(* Harm if broken: an empty area as tall as the keyboard stays on screen.  *)
NoKeyboardSpaceLeft == ~open => offset <= Last(0)
=============================================================================
