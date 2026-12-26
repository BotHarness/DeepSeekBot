------------------------ MODULE PermissionNotice ------------------------
(***************************************************************************)
(* When the Host restores the permission mode of a Bot's chat Session and  *)
(* tells the owner about it (ADR-0205, #6424).                             *)
(*   Align   `admitSession` in features/workspaces/plugin.ts. It runs      *)
(*           before every step and when an Agent is set up for the Session. *)
(*   Notice  the DM that `recordOrchestratorPermission` sends.             *)
(*                                                                         *)
(* A mode stands for the sandbox mode and the approval policy together.    *)
(* Each boolean constant is TRUE in the real code. FALSE removes that      *)
(* rule, so the broken configurations show what it buys.                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Sessions,          \* chat Sessions of one Bot
    MaxRestarts,
    NoticeOnce,        \* a Session that was told gets no second notice (#6424)
    MarkBeforeSave,    \* the Session is marked before the DM is saved, not after
    OwesAfterFailure,  \* a notice that could not be saved is sent on the next admission
    SetupRecords       \* Agent setup records the mode it applied, like a step does

Modes == {"workspace", "full"}
None == "none"

VARIABLES
    setting,   \* the mode that the Bot's Full access switch asks for
    mode,      \* the mode each Session has now
    applied,   \* `appliedPermission`: the mode the Host last recorded
    noticed,   \* Sessions that `notices` holds as told
    owed,      \* Sessions that `notices` holds as owed
    saving,    \* notices that wait for the DM to be saved
    saved,     \* notices in the DM from this Host run
    wrote,     \* the mode the Host really left in the Session in this run
    untold,    \* Sessions with a restored change that no saved notice covers
    false,     \* a notice was sent although nobody changed the Session
    missed,    \* an admission left a restored change neither told nor being told
    restarts

vars == <<setting, mode, applied, noticed, owed, saving, saved, wrote, untold, false, missed, restarts>>

TypeOK ==
    /\ setting \in Modes
    /\ mode \in [Sessions -> Modes]
    /\ applied \in [Sessions -> Modes \union {None}]
    /\ noticed \in SUBSET Sessions
    /\ owed \in SUBSET Sessions
    /\ untold \in SUBSET Sessions
    /\ saving \in [Sessions -> 0..2]
    /\ saved \in [Sessions -> 0..2]
    /\ wrote \in [Sessions -> Modes \union {None}]
    /\ false \in BOOLEAN
    /\ missed \in BOOLEAN
    /\ restarts \in 0..MaxRestarts

Init ==
    /\ setting = "workspace"
    /\ mode = [s \in Sessions |-> "workspace"]
    /\ applied = [s \in Sessions |-> None]
    /\ noticed = {}
    /\ owed = {}
    /\ untold = {}
    /\ saving = [s \in Sessions |-> 0]
    /\ saved = [s \in Sessions |-> 0]
    /\ wrote = [s \in Sessions |-> None]
    /\ false = FALSE
    /\ missed = FALSE
    /\ restarts = 0

-----------------------------------------------------------------------------
\* The owner uses the Full access switch. No Session changes until it is aligned.
ChangeSetting ==
    /\ setting' = IF setting = "full" THEN "workspace" ELSE "full"
    /\ UNCHANGED <<mode, applied, noticed, owed, saving, saved, wrote, untold, false, missed, restarts>>

\* `/permission` or a client that still shows DSH's own picker.
ChangeOutside(s) ==
    /\ mode' = [mode EXCEPT ![s] = IF @ = "full" THEN "workspace" ELSE "full"]
    /\ UNCHANGED <<setting, applied, noticed, owed, saving, saved, wrote, untold, false, missed, restarts>>

\* `alignOrchestratorPermission`, then `recordOrchestratorPermission`. Both are
\* synchronous, so nothing comes between them.
Align(s, records) ==
    LET changed == mode[s] # setting
        outside == wrote[s] # None /\ mode[s] # wrote[s]
        restored == changed /\ applied[s] = setting
        told == NoticeOnce /\ s \in noticed
        tells == records /\ ~told /\ (restored \/ s \in owed)
        \* A change is only reported while the setting stayed the same.
        news == changed /\ outside /\ wrote[s] = setting
    IN
    /\ mode' = [mode EXCEPT ![s] = setting]
    /\ wrote' = [wrote EXCEPT ![s] = setting]
    /\ applied' = IF records THEN [applied EXCEPT ![s] = setting] ELSE applied
    /\ saving[s] + saved[s] < 2
    /\ saving' = IF tells THEN [saving EXCEPT ![s] = @ + 1] ELSE saving
    /\ noticed' = IF tells /\ MarkBeforeSave THEN noticed \union {s} ELSE noticed
    /\ owed' = IF tells THEN owed \ {s} ELSE owed
    /\ untold' = IF news /\ saved[s] = 0 THEN untold \union {s} ELSE untold
    /\ false' = (false \/ (tells /\ s \notin untold'))
    /\ missed' = (missed \/ (s \in untold' /\ saving'[s] = 0))
    /\ UNCHANGED <<setting, saved, restarts>>

Step(s) == Align(s, TRUE)
Setup(s) == Align(s, SetupRecords)

SaveOk(s) ==
    /\ saving[s] > 0
    /\ saving' = [saving EXCEPT ![s] = @ - 1]
    /\ saved' = [saved EXCEPT ![s] = @ + 1]
    /\ noticed' = noticed \union {s}
    /\ untold' = untold \ {s}
    /\ UNCHANGED <<setting, mode, applied, owed, wrote, false, missed, restarts>>

\* The DM could not be opened, or the message could not be saved.
SaveFails(s) ==
    /\ saving[s] > 0
    /\ saving' = [saving EXCEPT ![s] = @ - 1]
    /\ noticed' = IF OwesAfterFailure THEN noticed \ {s} ELSE noticed
    /\ owed' = IF OwesAfterFailure THEN owed \union {s} ELSE owed
    /\ UNCHANGED <<setting, mode, applied, saved, wrote, untold, false, missed, restarts>>

\* The Session log keeps its mode. The records are in memory only.
Restart ==
    /\ restarts < MaxRestarts
    /\ restarts' = restarts + 1
    /\ applied' = [s \in Sessions |-> None]
    /\ wrote' = [s \in Sessions |-> None]
    /\ noticed' = {}
    /\ owed' = {}
    /\ untold' = {}
    /\ saving' = [s \in Sessions |-> 0]
    /\ saved' = [s \in Sessions |-> 0]
    /\ UNCHANGED <<setting, mode, false, missed>>

Next ==
    \/ ChangeSetting
    \/ Restart
    \/ \E s \in Sessions :
        \/ ChangeOutside(s) \/ Step(s) \/ Setup(s) \/ SaveOk(s) \/ SaveFails(s)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* One Session gets at most one notice in one Host run. Harm if broken:    *)
(* the DM fills with the same message, as in #6424.                        *)
OneNoticePerRun == \A s \in Sessions : saving[s] + saved[s] <= 1

(* A notice is sent only after somebody changed the Session outside the    *)
(* Bot's settings. Harm if broken: the owner used the switch and is told   *)
(* that the Session was changed behind it.                                 *)
NoFalseNotice == ~false

(* After every admission, a restored change is told, being told, or was    *)
(* told before in this run. Harm if broken: the mode somebody chose goes   *)
(* back without a word.                                                    *)
NoSilentRestore == ~missed
=============================================================================
