----------------------------- MODULE MediaReads -----------------------------
(***************************************************************************)
(* Photos on the phone: shared reads and what stays in memory (#6383).     *)
(*                                                                         *)
(* A bubble, a gallery tile or the viewer shows a photo. Screens that show *)
(* the same file share one read. Any of them may close at any time.        *)
(*                                                                         *)
(* Code: packages/host-client/src/media-cache.ts                           *)
(*   Open, Close   `cacheMedia`, `follow` and its `leave`.                 *)
(*   Fetched       the bytes are here and the write to the disk starts.    *)
(*                 Nothing can stop that write.                            *)
(*   Arrive        the write ends and every reader gets the file.          *)
(* Code: apps/mobile/src/ui/primitives/resource-image.tsx                  *)
(*   Arrive        draws with `memory` or `none`; the viewer asks `disk`.  *)
(*                                                                         *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)
EXTENDS FiniteSets, Naturals

CONSTANTS
    Screens,
    Viewers,          \* the Screens that show the original
    LastReaderStops,  \* the read stops only when its last reader closes
    WriteFinishes,    \* a file being written stays taken until it is done
    ViewerForgets     \* the viewer keeps no original in memory

VARIABLES
    state,  \* per Screen: "closed", "waiting", "shown" or "failed"
    first,  \* per file: the Screen that started the read, or "none"
    writes, \* per file: writes to the disk that have not ended
    saved,  \* files on the phone's disk
    kept    \* files that stay decoded in memory

vars == <<state, first, writes, saved, kept>>
Files == {"small", "original"}
File(s) == IF s \in Viewers THEN "original" ELSE "small"
Waiting(f) == {s \in Screens : File(s) = f /\ state[s] = "waiting"}

TypeOK ==
    /\ state \in [Screens -> {"closed", "waiting", "shown", "failed"}]
    /\ first \in [Files -> Screens \cup {"none"}]
    /\ writes \in [Files -> 0..2]
    /\ saved \subseteq Files
    /\ kept \subseteq Files

Init ==
    /\ state = [s \in Screens |-> "closed"]
    /\ first = [f \in Files |-> "none"]
    /\ writes = [f \in Files |-> 0]
    /\ saved = {} /\ kept = {}

Keep(f) == IF f = "original" /\ ViewerForgets THEN kept ELSE kept \cup {f}

Open(s) ==
    LET f == File(s) IN
    /\ state[s] = "closed"
    /\ IF f \in saved
       THEN /\ state' = [state EXCEPT ![s] = "shown"]
            /\ kept' = Keep(f)
            /\ UNCHANGED first
       ELSE /\ state' = [state EXCEPT ![s] = "waiting"]
            /\ first' = [first EXCEPT ![f] = IF @ = "none" THEN s ELSE @]
            /\ UNCHANGED kept
    /\ UNCHANGED <<writes, saved>>

Close(s) ==
    LET f == File(s)
        stops == state[s] = "waiting" /\ (WriteFinishes => writes[f] = 0) /\
                 IF LastReaderStops THEN Waiting(f) = {s} ELSE first[f] = s
    IN
    /\ state[s] # "closed"
    /\ state' = [t \in Screens |->
                    IF t = s THEN "closed"
                    ELSE IF stops /\ t \in Waiting(f) THEN "failed" ELSE state[t]]
    /\ first' = IF stops THEN [first EXCEPT ![f] = "none"] ELSE first
    /\ UNCHANGED <<writes, saved, kept>>

Fetched(f) ==
    /\ first[f] # "none" /\ writes[f] < 2
    /\ writes[f] = 0 \/ ~WriteFinishes
    /\ writes' = [writes EXCEPT ![f] = @ + 1]
    /\ UNCHANGED <<state, first, saved, kept>>

Arrive(f) ==
    /\ writes[f] > 0
    /\ writes' = [writes EXCEPT ![f] = @ - 1]
    /\ state' = [s \in Screens |-> IF s \in Waiting(f) THEN "shown" ELSE state[s]]
    /\ first' = [first EXCEPT ![f] = "none"]
    /\ saved' = saved \cup {f}
    /\ kept' = Keep(f)

Next == (\E s \in Screens : Open(s) \/ Close(s)) \/ (\E f \in Files : Fetched(f) \/ Arrive(f))
Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Harm if broken: closing one screen makes the other say "Image           *)
(* unavailable" for a photo that the Host has.                             *)
OthersKeepLoading == \A s \in Screens : state[s] # "failed"

(* Harm if broken: two writes use the same temporary file, and the photo   *)
(* fails to load after a quick close and reopen.                           *)
OneWrite == \A f \in Files : writes[f] < 2

(* Harm if broken: every photo opened full screen stays in memory.         *)
OriginalsAreForgotten == "original" \notin kept
=============================================================================
