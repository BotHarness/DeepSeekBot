----------------------------- MODULE SheetOpen -----------------------------
(***************************************************************************)
(* A page asked for while a sheet closes still opens on iOS (#6446).       *)
(*                                                                         *)
(* Pages 1..3 are opened in that order, 0 is no page. JavaScript says      *)
(* which page it wants, and the native stack presents or dismisses it.     *)
(*                                                                         *)
(* Code: patches/react-native-screens@4.30.1.patch, `RNSScreenStack.mm`    *)
(*   Open, Leave JavaScript changes what it wants and React updates the    *)
(*               stack: `updateContainer`, `setModalViewControllers`.      *)
(*   Drag        the person starts to close the sheet by hand.             *)
(*   Cancel      the person lets go and the sheet stays.                   *)
(*   Closed      the sheet is gone. iOS reports it to the stack with       *)
(*               `presentationControllerDidDismiss`, unless React already  *)
(*               removed that sheet.                                       *)
(*   Again       the block of `updateContainerAfterDismissalOf`, one turn  *)
(*               after the sheet closed or came back.                      *)
(*   Shown, Dismissed  an animation the stack started has ended.           *)
(*                                                                         *)
(* `busy` is `_updatingModals`: while it is set, every update only sets    *)
(* `later`, which is `_scheduleModalsUpdate`.                              *)
(* Not modelled: two sheets on top of each other, sheets of another        *)
(* library, a presentation that UIKit refuses, and a closing sheet without *)
(* a transition coordinator, where the code clears `busy` but does not     *)
(* update again.                                                           *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
    ClearsBusy,   \* the block after a closing sheet clears `busy`
    UpdatesAgain  \* and then updates the stack

VARIABLES
    want,     \* the page JavaScript wants
    top,      \* the page on the screen
    phase,    \* "rest", "drag", "opening" or "closing"
    busy,
    later,
    waits,    \* the page the block waits for, 0 if none
    block,    \* the block is queued
    known,    \* React still has the page on the screen
    next      \* the next page to open

vars == <<want, top, phase, busy, later, waits, block, known, next>>

Init ==
    /\ want = 0 /\ top = 0 /\ phase = "rest" /\ busy = FALSE /\ later = FALSE
    /\ waits = 0 /\ block = FALSE /\ known = TRUE /\ next = 1

(* The stack after JavaScript wants page w. The arguments are the values   *)
(* before the update.                                                      *)
Update(w, t, p, b, a) ==
    IF b THEN /\ later' = TRUE /\ busy' = TRUE
              /\ top' = t /\ phase' = p /\ waits' = a
    ELSE IF w = t THEN /\ later' = FALSE /\ busy' = FALSE
                       /\ top' = t /\ phase' = p /\ waits' = a
    ELSE IF p = "drag" THEN /\ later' = FALSE /\ busy' = TRUE
                            /\ top' = t /\ phase' = p /\ waits' = t
    ELSE IF t # 0 THEN /\ later' = FALSE /\ busy' = TRUE
                       /\ top' = t /\ phase' = "closing" /\ waits' = a
    ELSE /\ later' = FALSE /\ busy' = TRUE
         /\ top' = w /\ phase' = "opening" /\ waits' = a

Open ==
    /\ next <= 3
    /\ want' = next /\ next' = next + 1
    /\ Update(next, top, phase, busy, waits)
    /\ UNCHANGED <<block, known>>

Leave ==
    /\ want # 0
    /\ want' = 0 /\ known' = FALSE
    /\ Update(0, top, phase, busy, waits)
    /\ UNCHANGED <<block, next>>

Drag ==
    /\ top # 0 /\ phase = "rest" /\ ~busy
    /\ phase' = "drag"
    /\ UNCHANGED <<want, top, busy, later, waits, block, known, next>>

Cancel ==
    /\ phase = "drag"
    /\ phase' = "rest" /\ block' = (block \/ waits # 0)
    /\ UNCHANGED <<want, top, busy, later, waits, known, next>>

Closed ==
    /\ phase = "drag"
    /\ phase' = "rest" /\ top' = 0 /\ known' = TRUE
    /\ block' = (block \/ waits # 0)
    /\ IF known THEN busy' = FALSE /\ waits' = 0 ELSE UNCHANGED <<busy, waits>>
    /\ want' = IF want = top THEN 0 ELSE want
    /\ UNCHANGED <<later, next>>

Again ==
    /\ block
    /\ block' = FALSE
    /\ LET free == ClearsBusy /\ waits # 0
           b == IF free THEN FALSE ELSE busy
           a == IF free THEN 0 ELSE waits IN
       IF UpdatesAgain
       THEN Update(want, top, phase, b, a)
       ELSE busy' = b /\ waits' = a /\ UNCHANGED <<top, phase, later>>
    /\ UNCHANGED <<want, known, next>>

Finish(t) ==
    /\ known' = IF t = 0 THEN TRUE ELSE want = t
    /\ IF later \/ (t = 0 /\ want # 0)
       THEN Update(want, t, "rest", FALSE, waits)
       ELSE /\ busy' = FALSE /\ top' = t /\ phase' = "rest"
            /\ UNCHANGED <<later, waits>>
    /\ UNCHANGED <<want, block, next>>

Shown == phase = "opening" /\ Finish(top)
Dismissed == phase = "closing" /\ Finish(0)

Next == Open \/ Leave \/ Drag \/ Cancel \/ Closed \/ Again \/ Shown \/ Dismissed

(* iOS ends every animation, the block runs, and the person lets go.       *)
Fairness == WF_vars(Shown) /\ WF_vars(Dismissed) /\ WF_vars(Again)
            /\ WF_vars(Cancel \/ Closed)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
Quiet == phase = "rest" /\ ~block

(* Harm if broken: no sheet opens again until the app restarts.            *)
NeverStuck == Quiet => ~busy

(* Harm if broken: the page is open for JavaScript but not on the screen,  *)
(* and the page behind it ignores taps.                                    *)
ShowsWanted == Quiet /\ ~busy => top = want

(* Harm if broken: a page the person asked for never appears.              *)
Opens == \A page \in 1..3 : (want = page) ~> (top = page \/ want # page)

TypeOK == /\ want \in 0..3 /\ top \in 0..3 /\ waits \in 0..3 /\ next \in 1..4
          /\ phase \in {"rest", "drag", "opening", "closing"}
=============================================================================
