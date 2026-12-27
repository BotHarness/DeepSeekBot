------------------------------ MODULE ShortChat ------------------------------
(***************************************************************************)
(* A chat shorter than the screen does not stay behind the keyboard        *)
(* (#6437).                                                                *)
(*                                                                         *)
(* The rows of a short chat sit at the bottom of a page as tall as the     *)
(* screen, so there is empty space above them. An open keyboard adds       *)
(* space below, and the list can then scroll into the empty space, which   *)
(* puts the rows behind the keyboard.                                      *)
(*                                                                         *)
(* Offsets: 0 is the top of the page. Latest shows the last row above the  *)
(* composer. Empty is where the first row is right below the header.       *)
(*                                                                         *)
(* Code: apps/mobile/src/ui/chat/follow-latest.ts                          *)
(*   Grab, Drag      `onScrollBeginDrag`, `onScroll`.                      *)
(*   Release         `settle`, after the drag or its momentum ends.        *)
(*   KeyboardMoves   `onKeyboardStart`.                                    *)
(*   KeyboardRests   `onKeyboardEnd`.                                      *)
(*   Receive         a row arrives at the bottom.                          *)
(*   Lowest          `lowestRest` in short-chat.ts.                        *)
(*                                                                         *)
(* Not modelled: rows that get shorter or go away while the list is        *)
(* scrolled, and Android, whose list is upside down.                       *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
    LimitsShortChats,  \* a released short chat leaves the empty space
    MeasuresRows,      \* it goes only as far as its first row needs
    SettlesLate        \* a release while the keyboard moves is settled later

VARIABLES
    rows,       \* height of all rows
    offset,     \* where the list is
    keyboard,   \* height of the keyboard
    moving,     \* the keyboard is moving
    held,       \* a finger is on the list
    following,  \* the list follows the last row
    cut         \* a release pulled the first row under the header again

vars == <<rows, offset, keyboard, moving, held, following, cut>>

Screen == 4
Tall == 2
Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b

Latest(r, k) == Max(r, Screen) + k - Screen
Empty(r) == Max(0, Screen - r)
Short(r) == r <= Screen
Lowest(r, k) == Min(Latest(r, k), Empty(r))

TypeOK ==
    /\ rows \in 0..6 /\ keyboard \in {0, Tall}
    /\ offset \in 0..Latest(rows, keyboard)
    /\ {moving, held, following, cut} \subseteq BOOLEAN

Init ==
    /\ rows \in 0..6 /\ keyboard = 0
    /\ offset = Latest(rows, 0)
    /\ moving = FALSE /\ held = FALSE /\ following = TRUE /\ cut = FALSE

SettledOffset(k) ==
    IF Short(rows) /\ LimitsShortChats
    THEN Max(offset, IF MeasuresRows THEN Lowest(rows, k) ELSE Latest(rows, k))
    ELSE offset

Settle(k) ==
    /\ offset' = SettledOffset(k)
    /\ following' = (offset' = Latest(rows, k))
    /\ cut' = (cut \/ (offset <= Empty(rows) /\ offset' > Empty(rows)
                       /\ Lowest(rows, k) < Latest(rows, k)))

Grab ==
    /\ ~held
    /\ held' = TRUE /\ following' = FALSE
    /\ UNCHANGED <<rows, offset, keyboard, moving, cut>>

Drag ==
    /\ held
    /\ offset' \in 0..Latest(rows, keyboard)
    /\ UNCHANGED <<rows, keyboard, moving, held, following, cut>>

Release ==
    /\ held
    /\ held' = FALSE
    /\ IF moving
       THEN UNCHANGED <<offset, cut, following>>
       ELSE Settle(keyboard)
    /\ UNCHANGED <<rows, keyboard, moving>>

KeyboardMoves ==
    /\ ~moving
    /\ moving' = TRUE
    /\ keyboard' = IF keyboard = 0 THEN Tall ELSE 0
    /\ offset' = IF following THEN Latest(rows, keyboard')
                 ELSE Min(offset, Latest(rows, keyboard'))
    /\ UNCHANGED <<rows, held, following, cut>>

KeyboardRests ==
    /\ moving
    /\ moving' = FALSE
    /\ IF SettlesLate /\ ~held /\ ~following
       THEN Settle(keyboard)
       ELSE UNCHANGED <<offset, following, cut>>
    /\ UNCHANGED <<rows, keyboard, held>>

Receive ==
    /\ rows < 6
    /\ rows' = rows + 1
    /\ offset' = IF following THEN Latest(rows', keyboard)
                 ELSE IF Empty(rows) > 0 THEN Max(0, offset - 1) ELSE offset
    /\ UNCHANGED <<keyboard, moving, held, following, cut>>

Next == Grab \/ Drag \/ Release \/ KeyboardMoves \/ KeyboardRests \/ Receive

Spec == Init /\ [][Next]_vars

AtRest == ~held /\ ~moving

-----------------------------------------------------------------------------
(* Harm if broken: the messages are behind the keyboard and only empty     *)
(* space is on screen (#6437).                                             *)
NoEmptySpace == AtRest => offset >= Lowest(rows, keyboard)

(* Harm if broken: with the keyboard open, the first messages of a chat    *)
(* that almost fills the screen cannot be read.                            *)
FirstRowReachable == ~cut
=============================================================================
