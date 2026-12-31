----------------------------- MODULE DataReset -----------------------------
(***************************************************************************)
(* "Clear all BotHarness data" (#2426, #6466). The owner accepts it once.  *)
(* A marker file then makes the Host clear the data when it exits and, if  *)
(* that did not finish, when it starts again.                              *)
(*   Accept          `confirm` in packages/core/src/data-reset/reset.ts    *)
(*   Clear*, Settle  `applyPendingDataReset`, one deletion at a time, so   *)
(*                   the process can stop between any two of them          *)
(*                                                                         *)
(* The data is one database and one other file. Another program can lock   *)
(* either of them at any time, as Windows does for an open file.           *)
(* Each boolean constant is TRUE in the real code. FALSE removes that      *)
(* rule, so the broken configurations show what it buys.                   *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    MaxAccepts,
    ForgetWhenCleared,  \* a start that cleared the database removes the marker, whatever is left
    KeepWhileDatabase,  \* the marker stays while the old database could not be deleted
    StopWhilePending,   \* a Host with a marker left saves nothing
    PastFailures        \* one file that cannot be deleted does not protect the others

VARIABLES
    host,       \* "off", "exiting", "starting" or "on"
    marker,
    db,         \* "none", "old" (accepted for clearing), "new" (made after that)
    other,      \* the other file, same values
    dbLocked, otherLocked,
    todo,       \* what this pass still has to try
    failed,     \* something could not be deleted in this pass
    writable,   \* the running Host can save
    owner,      \* the owner accepted in this Host, so it clears on exit
    stuck,      \* a start deleted the database and still kept the marker
    lost,       \* data that nobody asked to clear was deleted
    skipped,    \* a pass left a database that it could have deleted
    accepts

vars == <<host, marker, db, other, dbLocked, otherLocked, todo, failed, writable, owner, stuck, lost, skipped, accepts>>

Data == {"none", "old", "new"}

TypeOK ==
    /\ host \in {"off", "exiting", "starting", "on"}
    /\ marker \in BOOLEAN
    /\ db \in Data
    /\ other \in Data
    /\ dbLocked \in BOOLEAN
    /\ otherLocked \in BOOLEAN
    /\ todo \in SUBSET {"db", "other"}
    /\ failed \in BOOLEAN
    /\ writable \in BOOLEAN
    /\ owner \in BOOLEAN
    /\ stuck \in BOOLEAN
    /\ lost \in BOOLEAN
    /\ skipped \in BOOLEAN
    /\ accepts \in 0..MaxAccepts

Init ==
    /\ host = "on" /\ marker = FALSE /\ db = "new" /\ other = "new"
    /\ dbLocked = FALSE /\ otherLocked = FALSE
    /\ todo = {} /\ failed = FALSE /\ writable = TRUE
    /\ owner = FALSE /\ stuck = FALSE
    /\ lost = FALSE /\ skipped = FALSE /\ accepts = 0

Lock ==
    /\ \/ dbLocked' = ~dbLocked /\ UNCHANGED otherLocked
       \/ otherLocked' = ~otherLocked /\ UNCHANGED dbLocked
    /\ UNCHANGED <<host, marker, db, other, todo, failed, writable, owner, stuck, lost, skipped, accepts>>

\* A Host that runs saves to both. It creates what is missing.
Save ==
    /\ host = "on" /\ writable
    /\ db' = "new" /\ other' = "new"
    /\ UNCHANGED <<host, marker, dbLocked, otherLocked, todo, failed, writable, owner, stuck, lost, skipped, accepts>>

Accept ==
    /\ host = "on" /\ writable /\ ~marker /\ accepts < MaxAccepts
    /\ marker' = TRUE /\ writable' = FALSE /\ accepts' = accepts + 1 /\ owner' = TRUE
    /\ db' = IF db = "none" THEN "none" ELSE "old"
    /\ other' = IF other = "none" THEN "none" ELSE "old"
    /\ UNCHANGED <<host, dbLocked, otherLocked, todo, failed, stuck, lost, skipped>>

\* Only the Host in which the owner accepted clears on exit.
Exit ==
    /\ host = "on"
    /\ host' = IF owner THEN "exiting" ELSE "off"
    /\ todo' = IF owner THEN {"db", "other"} ELSE {}
    /\ failed' = FALSE /\ writable' = FALSE /\ owner' = FALSE
    /\ UNCHANGED <<marker, db, other, dbLocked, otherLocked, stuck, lost, skipped, accepts>>

Start ==
    /\ host = "off"
    /\ host' = "starting"
    /\ todo' = IF marker THEN {"db", "other"} ELSE {}
    /\ failed' = FALSE
    /\ UNCHANGED <<marker, db, other, dbLocked, otherLocked, writable, owner, stuck, lost, skipped, accepts>>

Stop ==
    /\ host # "off"
    /\ host' = "off" /\ todo' = {} /\ failed' = FALSE /\ writable' = FALSE /\ owner' = FALSE
    /\ UNCHANGED <<marker, db, other, dbLocked, otherLocked, stuck, lost, skipped, accepts>>

ClearDatabase ==
    /\ "db" \in todo
    /\ LET blocked == ~PastFailures /\ failed IN
       /\ db' = IF dbLocked \/ blocked THEN db ELSE "none"
       /\ failed' = (failed \/ (dbLocked /\ db # "none"))
       /\ lost' = (lost \/ (db = "new" /\ db' = "none"))
       /\ skipped' = (skipped \/ (blocked /\ ~dbLocked /\ db # "none"))
    /\ todo' = todo \ {"db"}
    /\ UNCHANGED <<host, marker, other, dbLocked, otherLocked, writable, owner, stuck, accepts>>

ClearOther ==
    /\ "other" \in todo
    /\ LET blocked == ~PastFailures /\ failed IN
       /\ other' = IF otherLocked \/ blocked THEN other ELSE "none"
       /\ failed' = (failed \/ (otherLocked /\ other # "none"))
       /\ lost' = (lost \/ (other = "new" /\ other' = "none"))
    /\ todo' = todo \ {"other"}
    /\ UNCHANGED <<host, marker, db, dbLocked, otherLocked, writable, owner, stuck, skipped, accepts>>

Settle ==
    /\ host \in {"exiting", "starting"} /\ todo = {}
    /\ marker' = (marker /\ failed /\
           (\/ host = "exiting"
            \/ ~ForgetWhenCleared
            \/ KeepWhileDatabase /\ db # "none"))
    /\ host' = IF host = "exiting" THEN "off" ELSE "on"
    /\ writable' = (host = "starting" /\ (~marker' \/ ~StopWhilePending))
    /\ failed' = FALSE
    /\ stuck' = (stuck \/ (host = "starting" /\ marker' /\ db = "none"))
    /\ UNCHANGED <<db, other, dbLocked, otherLocked, todo, owner, lost, skipped, accepts>>

Next == Lock \/ Save \/ Accept \/ Exit \/ Start \/ Stop \/ ClearDatabase \/ ClearOther \/ Settle

Spec == Init /\ [][Next]_vars

\* Nothing made after the owner accepted is ever cleared by that reset.
NoNewDataCleared == ~lost

\* A database that the owner asked to clear is gone, or the reset is still pending.
ClearedOrPending == db = "old" => marker

\* A start that deleted the database finishes the reset, whatever else is left.
FinishedWhenCleared == ~stuck

\* One locked file does not keep a database that could be deleted.
DatabaseNotShielded == ~skipped
=============================================================================
