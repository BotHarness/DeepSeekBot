---------------------------- MODULE ChatsScreen ----------------------------
(***************************************************************************)
(* Quick taps and search on the phone's Chats screen (#6326, #6431).       *)
(*                                                                         *)
(* A tap pushes a chat. While the chat slides in, Chats still takes        *)
(* touches and still reports that it has focus.                            *)
(*                                                                         *)
(* Code: apps/mobile/src/ui/shell/open-conversation.ts                     *)
(*   Tap              `claimChatsTap`.                                     *)
(*   WindowEnds       `chatsTapWindowMs` passed. It is longer than the     *)
(*                    slide, so it cannot end during one.                  *)
(* Code: apps/mobile/src/ui/shell/tab-native-header.tsx                    *)
(*   OpenSearch, Type   the native search bar's callbacks.                 *)
(*   Close            the x beside the field. iOS 27 empties the field and *)
(*                    calls no search bar delegate method, so the patched  *)
(*                    `RNSSearchBar` reports `didDismissSearchController`. *)
(*   CloseKeyboard    `onBlur`; a tap on a result blurs too.               *)
(*   Arrive           Chats loses focus (`useFocusEffect` cleanup).        *)
(*                                                                         *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    OneTapPerWindow,     \* a second tap inside the window is refused
    TextKeepsField,      \* closing the keyboard keeps a field that holds text
    LeavingClearsSearch, \* leaving Chats clears the search
    CloseIsReported      \* the app hears that the field was closed

VARIABLES
    opened,   \* chats above Chats
    sliding,  \* a chat is sliding in
    window,   \* the last tap still holds its window
    field,    \* the search field shows
    typed,    \* the app believes the field holds text
    text,     \* the field really holds text
    filter,   \* the list shows only matches
    fresh     \* Chats came back and nothing was typed since

vars == <<opened, sliding, window, field, typed, text, filter, fresh>>

TypeOK ==
    /\ opened \in 0..3
    /\ {sliding, window, field, typed, text, filter, fresh} \subseteq BOOLEAN

Init ==
    /\ opened = 0 /\ sliding = FALSE /\ window = FALSE
    /\ field = FALSE /\ typed = FALSE /\ text = FALSE
    /\ filter = FALSE /\ fresh = TRUE

OnChats == opened = 0
Blurred == IF TextKeepsField THEN field /\ typed ELSE FALSE

Tap ==
    /\ OnChats \/ sliding
    /\ opened < 3
    /\ OneTapPerWindow => ~window
    /\ opened' = opened + 1
    /\ sliding' = TRUE
    /\ window' = TRUE
    /\ field' = Blurred
    /\ UNCHANGED <<typed, text, filter, fresh>>

Arrive ==
    /\ sliding
    /\ sliding' = FALSE
    /\ IF LeavingClearsSearch
       THEN field' = FALSE /\ typed' = FALSE /\ text' = FALSE /\ filter' = FALSE
       ELSE UNCHANGED <<field, typed, text, filter>>
    /\ UNCHANGED <<opened, window, fresh>>

WindowEnds ==
    /\ window /\ ~sliding
    /\ window' = FALSE
    /\ UNCHANGED <<opened, sliding, field, typed, text, filter, fresh>>

Back ==
    /\ opened > 0 /\ ~sliding
    /\ opened' = opened - 1
    /\ fresh' = TRUE
    /\ UNCHANGED <<sliding, window, field, typed, text, filter>>

OpenSearch ==
    /\ OnChats /\ ~field
    /\ field' = TRUE
    /\ typed' = FALSE /\ text' = FALSE
    /\ UNCHANGED <<opened, sliding, window, filter, fresh>>

Type(some) ==
    /\ OnChats /\ field
    /\ typed' = some /\ text' = some
    /\ filter' = some
    /\ fresh' = FALSE
    /\ UNCHANGED <<opened, sliding, window, field>>

CloseKeyboard ==
    /\ OnChats /\ field
    /\ field' = Blurred
    /\ UNCHANGED <<opened, sliding, window, typed, text, filter, fresh>>

Close ==
    /\ OnChats /\ field
    /\ text' = FALSE
    /\ IF CloseIsReported
       THEN field' = FALSE /\ typed' = FALSE /\ filter' = FALSE
       ELSE field' = Blurred /\ UNCHANGED <<typed, filter>>
    /\ UNCHANGED <<opened, sliding, window, fresh>>

Next ==
    \/ Tap \/ Arrive \/ WindowEnds \/ Back \/ OpenSearch
    \/ (\E some \in BOOLEAN : Type(some)) \/ CloseKeyboard \/ Close

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: Back shows another chat instead of Chats.               *)
OneChatOpens == opened <= 1

(* Harm if broken: chats are missing and nothing says why.                 *)
FilterHasField == OnChats /\ filter => field /\ text

(* Harm if broken: Back returns to old results instead of all chats.       *)
BackShowsAllChats == OnChats /\ fresh => ~filter
=============================================================================
