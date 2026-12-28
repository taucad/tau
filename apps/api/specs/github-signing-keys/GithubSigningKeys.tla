------------------------- MODULE GithubSigningKeys -------------------------
(***************************************************************************)
(* One device's key on one GitHub account, while the person removes the    *)
(* device. The code is GithubSigningKeysService (put, settle, forget,      *)
(* sweep) and SigningDevicesService.remove in apps/api. The device may ask *)
(* again after a crash, and a removal may not reach GitHub.                *)
(***************************************************************************)
CONSTANTS
  RowFirst,     \* the row is written before GitHub is asked
  LookAgain,    \* the device is looked at once more after its key was added
  RemoveFirst,  \* a removal is written down before it looks for keys
  RowStays,     \* a removal keeps the row while a request may still be under way
  Faults,       \* the server may stop, and GitHub may not answer a removal
  SweepRuns     \* another device finishes what is left

VARIABLES
  removed,   \* the device is marked as removed
  row,       \* "none", "asked" (no number yet) or "known"
  there,     \* the key is on GitHub
  add,       \* where the device's request is
  forget,    \* where the removal is
  seen       \* the row as the removal read it

vars == <<removed, row, there, add, forget, seen>>

TypeOK ==
  /\ removed \in BOOLEAN /\ there \in BOOLEAN
  /\ row \in {"none", "asked", "known"} /\ seen \in {"none", "asked", "known"}
  /\ add \in {"idle", "checked", "asking", "added", "written", "undo", "on", "refused"}
  /\ forget \in {"idle", "marked", "read", "done"}

Init ==
  /\ removed = FALSE /\ row = "none" /\ there = FALSE
  /\ add = "idle" /\ forget = "idle" /\ seen = "none"

Erased == IF RowStays THEN "asked" ELSE "none"

(* The request. *)
Check ==
  /\ add \in {"idle", "on"}
  /\ add' = IF removed THEN "refused" ELSE "checked"
  /\ UNCHANGED <<removed, row, there, forget, seen>>
Ask ==
  /\ add = "checked"
  /\ row' = IF RowFirst /\ row = "none" THEN "asked" ELSE row
  /\ add' = "asking"
  /\ UNCHANGED <<removed, there, forget, seen>>
Added ==
  /\ add = "asking" /\ there' = TRUE /\ add' = "added"
  /\ UNCHANGED <<removed, row, forget, seen>>
Write ==
  /\ add = "added"
  /\ IF row = "none" /\ RowFirst
       THEN add' = "undo" /\ row' = row
       ELSE add' = "written" /\ row' = "known"
  /\ UNCHANGED <<removed, there, forget, seen>>
Look ==
  /\ add = "written"
  /\ add' = IF LookAgain /\ removed THEN "undo" ELSE "on"
  /\ UNCHANGED <<removed, row, there, forget, seen>>
Undo ==
  /\ add = "undo" /\ there' = FALSE /\ row' = Erased /\ add' = "refused"
  /\ UNCHANGED <<removed, forget, seen>>
(* The server stops in the middle. The device asks again later, if ever. *)
Crash ==
  /\ Faults /\ add \in {"checked", "asking", "added", "written", "undo"}
  /\ add' = "idle"
  /\ UNCHANGED <<removed, row, there, forget, seen>>

(* The removal. *)
Mark ==
  /\ forget = "idle"
  /\ IF RemoveFirst
       THEN removed' = TRUE /\ forget' = "marked" /\ seen' = seen
       ELSE removed' = removed /\ forget' = "read" /\ seen' = row
  /\ UNCHANGED <<row, there, add>>
Read ==
  /\ forget = "marked" /\ seen' = row /\ forget' = "read"
  /\ UNCHANGED <<removed, row, there, add>>
Erase ==
  /\ forget = "read" /\ forget' = "done" /\ removed' = TRUE
  /\ \/ (* GitHub answers. Without a number the key is looked for. *)
        /\ seen # "none" /\ (seen = "known" \/ there)
        /\ there' = FALSE /\ row' = Erased
     \/ /\ Faults \/ seen = "none" \/ (seen = "asked" /\ ~there)
        /\ UNCHANGED <<there, row>>
  /\ UNCHANGED <<add, seen>>

(* Another device's request. *)
Sweep ==
  /\ SweepRuns /\ removed /\ row # "none" /\ (row = "known" \/ there)
  /\ there' = FALSE /\ row' = Erased
  /\ UNCHANGED <<removed, add, forget, seen>>
(* An hour after the removal no request from before it is still under way. *)
Drop ==
  /\ SweepRuns /\ removed /\ row = "asked" /\ ~there /\ add \in {"idle", "on", "refused"}
  /\ row' = "none"
  /\ UNCHANGED <<removed, there, add, forget, seen>>

Next == Check \/ Ask \/ Added \/ Write \/ Look \/ Undo \/ Crash \/ Mark \/ Read \/ Erase \/ Sweep \/ Drop

Spec ==
  /\ Init /\ [][Next]_vars
  /\ WF_vars(Check) /\ WF_vars(Ask \/ Added \/ Write \/ Look \/ Undo)
  /\ WF_vars(Read \/ Erase) /\ WF_vars(Sweep)

(* A removed device's key leaves GitHub and does not come back. *)
RemovedKeyGoes == [](removed => <>[](~there))
(* Unless the device is being removed, a key that is on is there. *)
OnIsThere == (add = "on" /\ forget = "idle") => (there /\ row = "known")
=============================================================================
