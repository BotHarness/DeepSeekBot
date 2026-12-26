---------------------------- MODULE ChatOpening ----------------------------
(***************************************************************************)
(* A chat shorter than the screen draws all of its rows (#6325).           *)
(*                                                                         *)
(* The list opens at its last row and draws no other row until it reports  *)
(* one scroll. A short chat is already at its end, so no scroll happens by *)
(* itself: the code moves the list one point and back.                     *)
(*                                                                         *)
(* Code: apps/mobile/src/ui/chat/follow-latest.ts                          *)
(*   Check        a frame in `confirm` that finds the list in place.       *)
(*   Send         `send`, then `jumpToLatest`, before the list settled.    *)
(*   Pin          `reportFirstScroll` for a settled list: at once after a  *)
(*                send, in a `pin` frame after the keyboard rests.         *)
(*   KeyboardMoves, KeyboardRests   `onKeyboardStart`, `onKeyboardEnd`.    *)
(*                                                                         *)
(* Not modelled: a person who drags the list. The drag itself is a scroll. *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
CONSTANTS
    CheckReports,      \* the first check in place moves the list
    SentReports,       \* a list that settled early is checked too
    WaitsForKeyboard   \* the move is kept for later while the keyboard moves

VARIABLES
    settled,   \* the list counts as placed
    awaiting,  \* `awaitingScroll`
    scrolled,  \* the list reported a scroll, so it draws every row
    pinned,    \* a pin frame is waiting
    keyboard   \* the keyboard is moving

vars == <<settled, awaiting, scrolled, pinned, keyboard>>

TypeOK == {settled, awaiting, scrolled, pinned, keyboard} \subseteq BOOLEAN

Init ==
    /\ settled = FALSE /\ awaiting = TRUE /\ scrolled = FALSE
    /\ pinned = TRUE /\ keyboard = FALSE

\* `reportFirstScroll`. A move while the keyboard moves is dropped.
Report(allowed) ==
    IF allowed /\ awaiting /\ (WaitsForKeyboard => ~keyboard)
    THEN awaiting' = FALSE /\ scrolled' = (scrolled \/ ~keyboard)
    ELSE UNCHANGED <<awaiting, scrolled>>

Check ==
    /\ ~settled /\ ~pinned
    /\ Report(CheckReports)
    /\ settled' = TRUE
    /\ UNCHANGED <<pinned, keyboard>>

Pin ==
    /\ pinned /\ ~keyboard
    /\ pinned' = FALSE
    /\ Report(settled /\ SentReports)
    /\ UNCHANGED <<settled, keyboard>>

Send ==
    /\ ~settled
    /\ settled' = TRUE
    /\ pinned' = (pinned \/ (SentReports /\ ~keyboard))
    /\ UNCHANGED <<awaiting, scrolled, keyboard>>

KeyboardMoves ==
    /\ ~keyboard
    /\ keyboard' = TRUE
    /\ pinned' = FALSE
    /\ UNCHANGED <<settled, awaiting, scrolled>>

KeyboardRests ==
    /\ keyboard
    /\ keyboard' = FALSE
    /\ pinned' = TRUE
    /\ UNCHANGED <<settled, awaiting, scrolled>>

Next == Check \/ Pin \/ Send \/ KeyboardMoves \/ KeyboardRests

\* The keyboard may move again and again, but some frames run between moves.
Spec == Init /\ [][Next]_vars /\ SF_vars(Check) /\ SF_vars(Pin) /\ WF_vars(KeyboardRests)

-----------------------------------------------------------------------------
(* Harm if broken: the chat looks empty and new messages stay hidden.      *)
EveryRowIsDrawn == <>scrolled
=============================================================================
