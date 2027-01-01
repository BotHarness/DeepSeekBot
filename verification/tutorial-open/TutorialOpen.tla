---------------------------- MODULE TutorialOpen ----------------------------
(***************************************************************************)
(* The tutorial opens when it should (#6469).                              *)
(*                                                                         *)
(* A new user first sees the welcome pages and then the guide that points  *)
(* at the views. The same tutorial opens again from Bot settings.          *)
(*                                                                         *)
(* Code: packages/client/src/client                                        *)
(*   Enter       the overlay in `onboarding-view.tsx` is mounted.          *)
(*   Auto        `tryAutoOpen`, once for each time Bot mode is entered.    *)
(*   Leave       the overlay is unmounted: `pauseGuide`.                   *)
(*   CloseWelcome `closeIntro` in `onboarding.ts`.                         *)
(*   Finish, Skip the person ends the guide.                               *)
(*   Press       the button in Bot settings: `openTutorial`.               *)
(*   Elsewhere   another window skips or pauses the shared tutorial.       *)
(*   ShowHint, CloseHint  the phone hint in `mobile-apps.tsx`.             *)
(*                                                                         *)
(* Not modelled: a dialog the person opens, which the tutorial waits for,  *)
(* a failed or reordered answer of the Host, the old tutorial without      *)
(* welcome pages, and a window without the workspace, which has no guide.  *)
(* Each boolean constant is TRUE in the real code.                         *)
(***************************************************************************)

CONSTANTS
    ContinueGuides,  \* start and continue open the guide
    RestartGuides,   \* the guide follows the welcome pages after a restart
    IgnoresHint      \* the tutorial does not wait for the phone hint

VARIABLES
    saved,    \* what the Host saved
    done,     \* the Host saved that the tutorial is finished
    read,     \* the welcome pages were closed once
    inside,   \* the person is in Bot mode
    auto,     \* this visit has not yet opened the tutorial by itself
    welcome,  \* the welcome pages are open
    guide,    \* the guide is open
    hint,     \* "new", "open" or "seen"
    pressed   \* the last step was the button in Bot settings

vars == <<saved, done, read, inside, auto, welcome, guide, hint, pressed>>

Init ==
    /\ saved = "not-started" /\ done = FALSE /\ read = FALSE
    /\ inside = FALSE /\ auto = FALSE /\ welcome = FALSE /\ guide = FALSE
    /\ hint = "new" /\ pressed = FALSE

Free == IgnoresHint \/ hint # "open"
Pending == saved = "not-started" /\ ~done /\ ~read

Enter ==
    /\ ~inside
    /\ inside' = TRUE /\ auto' = TRUE /\ pressed' = FALSE
    /\ UNCHANGED <<saved, done, read, welcome, guide, hint>>

Auto ==
    /\ inside /\ auto /\ Free
    /\ auto' = FALSE /\ pressed' = FALSE
    /\ IF welcome THEN UNCHANGED <<saved, welcome, guide>>
       ELSE IF Pending THEN welcome' = TRUE /\ UNCHANGED <<saved, guide>>
       ELSE IF ~done /\ saved \in {"not-started", "active"}
            THEN saved' = "active" /\ guide' = TRUE /\ UNCHANGED welcome
       ELSE UNCHANGED <<saved, welcome, guide>>
    /\ UNCHANGED <<done, read, inside, hint>>

Leave ==
    /\ inside
    /\ inside' = FALSE /\ auto' = FALSE /\ guide' = FALSE /\ pressed' = FALSE
    /\ saved' = IF guide /\ saved = "active" THEN "paused" ELSE saved
    /\ UNCHANGED <<done, read, welcome, hint>>

CloseWelcome ==
    /\ inside /\ welcome
    /\ welcome' = FALSE /\ read' = TRUE /\ pressed' = FALSE
    /\ IF saved = "not-started"
       THEN saved' = "active" /\ guide' = TRUE
       ELSE /\ guide' = (guide \/ (RestartGuides /\ saved = "active" /\ ~done))
            /\ UNCHANGED saved
    /\ UNCHANGED <<done, inside, auto, hint>>

Finish ==
    /\ inside /\ guide /\ ~welcome
    /\ guide' = FALSE /\ saved' = "paused" /\ done' = TRUE /\ pressed' = FALSE
    /\ UNCHANGED <<read, inside, auto, welcome, hint>>

Skip ==
    /\ inside /\ guide /\ ~welcome
    /\ guide' = FALSE /\ saved' = "skipped" /\ pressed' = FALSE
    /\ UNCHANGED <<done, read, inside, auto, welcome, hint>>

Press ==
    /\ inside /\ ~welcome /\ ~auto
    /\ pressed' = TRUE
    /\ IF Pending THEN welcome' = TRUE /\ UNCHANGED <<saved, done, guide>>
       ELSE IF done \/ saved = "skipped"
       THEN saved' = "active" /\ done' = FALSE /\ welcome' = TRUE
            /\ UNCHANGED guide
       ELSE /\ saved' = "active" /\ guide' = (guide \/ ContinueGuides)
            /\ UNCHANGED <<done, welcome>>
    /\ UNCHANGED <<read, inside, auto, hint>>

Elsewhere ==
    /\ saved = "active"
    /\ saved' \in {"skipped", "paused"}
    /\ guide' = FALSE /\ pressed' = FALSE
    /\ UNCHANGED <<done, read, inside, auto, welcome, hint>>

ShowHint ==
    /\ inside /\ hint = "new"
    /\ hint' = "open"
    /\ UNCHANGED <<saved, done, read, inside, auto, welcome, guide, pressed>>

CloseHint ==
    /\ hint = "open"
    /\ hint' = "seen"
    /\ UNCHANGED <<saved, done, read, inside, auto, welcome, guide, pressed>>

Next == Enter \/ Auto \/ Leave \/ CloseWelcome \/ Finish \/ Skip \/ Press
        \/ Elsewhere \/ ShowHint \/ CloseHint

(* The person may leave the hint open forever.                             *)
Spec == Init /\ [][Next]_vars /\ WF_vars(Auto)

-----------------------------------------------------------------------------
(* Harm if broken: the button in Bot settings does nothing.                *)
PressOpens == pressed => welcome \/ guide

(* Harm if broken: the person is in an unfinished tutorial that shows      *)
(* nothing.                                                                *)
ActiveShows == inside /\ ~auto /\ saved = "active" /\ ~done => welcome \/ guide

(* Harm if broken: a new user does not see the tutorial.                   *)
Welcomes == (inside /\ auto) ~> (~auto \/ ~inside)

TypeOK ==
    /\ saved \in {"not-started", "active", "paused", "skipped"}
    /\ hint \in {"new", "open", "seen"}
    /\ {done, read, inside, auto, welcome, guide, pressed} \subseteq BOOLEAN
=============================================================================
