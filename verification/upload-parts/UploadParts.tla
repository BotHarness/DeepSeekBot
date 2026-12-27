---------------------------- MODULE UploadParts ----------------------------
(***************************************************************************)
(* One large attachment on an encrypted device channel (#6314).            *)
(* docs/architecture/connect-channel-v1.md, "Large uploads".               *)
(*                                                                         *)
(* The phone sends a file in parts. The Host may stop reading for good,    *)
(* answer early, or read on. The person may cancel, and another request    *)
(* shares the channel.                                                     *)
(*                                                                         *)
(* Code: packages/host-client/src/encrypted-carrier.ts                     *)
(*   Send          the `request` with `parts: true`, then `sendRest`.      *)
(*   Cancel, Ask   `abort`, and any other request.                         *)
(* Code: packages/core/src/devices/encrypted-gateway.ts and                *)
(*       encrypted-gateway-parts.ts                                        *)
(*   Handle        one step of the session's serialized `operations`.      *)
(*   Drain         `PartWrite.taken` settles, then `acknowledge`.          *)
(*   AnswerEarly, Answer   the callback given to `collectAnswer`.          *)
(*                                                                         *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
    Parts,             \* parts in the file
    WaitOutsideQueue,  \* a slow loopback write does not hold the session queue
    AnswerEndsUpload,  \* an answer before the last part destroys the upstream
    WaitForFirst       \* the phone waits for the first part's credit too

VARIABLES
    phone,     \* "sending", "answered" or "cancelled"
    sent, acked,
    wire,      \* messages from the phone, in order
    upstream,  \* "none", "open", "ended" or "destroyed"
    got,       \* parts written to the loopback request, in order
    held,      \* a write waits for the loopback request to drain
    reading,   \* the Host application reads the request
    answered,  \* the Host answered the upload
    other      \* another request: "idle", "asked" or "answered"

vars == <<phone, sent, acked, wire, upstream, got, held, reading, answered, other>>

TypeOK ==
    /\ phone \in {"sending", "answered", "cancelled"}
    /\ {sent, acked} \subseteq 0..Parts
    /\ upstream \in {"none", "open", "ended", "destroyed"}
    /\ got \in Seq(1..Parts)
    /\ {held, reading, answered} \subseteq BOOLEAN
    /\ other \in {"idle", "asked", "answered"}

Init ==
    /\ phone = "sending" /\ sent = 0 /\ acked = 0 /\ wire = <<>>
    /\ upstream = "none" /\ got = <<>> /\ held = FALSE /\ reading = TRUE
    /\ answered = FALSE /\ other = "idle"

MaySend == sent = acked \/ (~WaitForFirst /\ sent = 1)

Send ==
    /\ phone = "sending" /\ sent < Parts /\ MaySend
    /\ sent' = sent + 1
    /\ wire' = Append(wire, [type |-> "part", n |-> sent + 1])
    /\ UNCHANGED <<phone, acked, upstream, got, held, reading, answered, other>>

Cancel ==
    /\ phone = "sending" /\ sent > 0
    /\ phone' = "cancelled"
    /\ wire' = Append(wire, [type |-> "cancel", n |-> 0])
    /\ UNCHANGED <<sent, acked, upstream, got, held, reading, answered, other>>

Ask ==
    /\ other = "idle"
    /\ other' = "asked"
    /\ wire' = Append(wire, [type |-> "other", n |-> 0])
    /\ UNCHANGED <<phone, sent, acked, upstream, got, held, reading, answered>>

SeeAnswer ==
    /\ answered /\ phone = "sending"
    /\ phone' = "answered"
    /\ UNCHANGED <<sent, acked, wire, upstream, got, held, reading, answered, other>>

HandlePart(n) ==
    LET live == upstream \in {"none", "open"} IN
    /\ got' = IF live THEN Append(got, n) ELSE got
    /\ upstream' = IF ~live THEN upstream ELSE IF n = Parts THEN "ended" ELSE "open"
    /\ held' = (held \/ (live /\ n < Parts /\ ~reading))
    /\ acked' = IF live /\ n < Parts /\ ~reading THEN acked ELSE acked + 1
    /\ UNCHANGED other

HandleCancel ==
    /\ upstream' = IF upstream \in {"open", "ended"} /\ ~answered THEN "destroyed" ELSE upstream
    /\ UNCHANGED <<got, held, acked, other>>

HandleOther ==
    /\ other' = "answered"
    /\ UNCHANGED <<upstream, got, held, acked>>

Handle ==
    /\ wire # <<>>
    /\ WaitOutsideQueue \/ ~held
    /\ wire' = Tail(wire)
    /\ CASE Head(wire).type = "part" -> HandlePart(Head(wire).n)
         [] Head(wire).type = "cancel" -> HandleCancel
         [] OTHER -> HandleOther
    /\ UNCHANGED <<phone, sent, reading, answered>>

Drain ==
    /\ held /\ (reading \/ upstream = "destroyed")
    /\ held' = FALSE
    /\ acked' = acked + 1
    /\ UNCHANGED <<phone, sent, wire, upstream, got, reading, answered, other>>

ToggleReading ==
    /\ reading' = ~reading
    /\ UNCHANGED <<phone, sent, acked, wire, upstream, got, held, answered, other>>

AnswerEarly ==
    /\ upstream = "open" /\ ~answered
    /\ answered' = TRUE
    /\ upstream' = IF AnswerEndsUpload THEN "destroyed" ELSE upstream
    /\ UNCHANGED <<phone, sent, acked, wire, got, held, reading, other>>

Answer ==
    /\ upstream = "ended" /\ ~answered
    /\ answered' = TRUE
    /\ UNCHANGED <<phone, sent, acked, wire, upstream, got, held, reading, other>>

Next == Send \/ Cancel \/ Ask \/ SeeAnswer \/ Handle \/ Drain \/ ToggleReading
        \/ AnswerEarly \/ Answer

\* No fairness for ToggleReading: a Host that stops reading may never read again.
Spec == Init /\ [][Next]_vars /\ WF_vars(Handle) /\ WF_vars(Drain) /\ WF_vars(SeeAnswer)

-----------------------------------------------------------------------------
(* A finished file has every part once, in order. Harm if broken: the Bot  *)
(* gets a damaged file.                                                    *)
FinishedIsWhole ==
    /\ \A i \in 1..Len(got) : got[i] = i
    /\ upstream = "ended" => Len(got) = Parts

(* One part waits at a time. Harm if broken: memory grows with the file.   *)
OnePartWaits == sent - acked <= 1

(* No request stays open after its answer. Harm if broken: closing the     *)
(* channel cannot reach it any more.                                       *)
AnswerClosesUpload == answered => upstream # "open"

(* Another request is answered even if the Host never reads the file.      *)
OthersAnswered == other = "asked" ~> other = "answered"

(* A cancel reaches the Host even if it never reads the file.              *)
CancelArrives == phone = "cancelled" ~> upstream # "open"
=============================================================================
