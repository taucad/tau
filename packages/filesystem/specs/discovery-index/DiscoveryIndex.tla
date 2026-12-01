--------------------------- MODULE DiscoveryIndex ---------------------------
(***************************************************************************)
(* The discovery index's own protocol: how evidence about one project      *)
(* directory reaches the authority's index, and when a read of the         *)
(* directory may install what it read as clean (project-library fast-path  *)
(* blueprint FW2, index-contract review A2, A4 and A6). `LibraryCatalog`   *)
(* treats "the index learns of a change" as one step; this module is what  *)
(* happens inside that step, between the authority, a sibling tab and an    *)
(* observer, which is a cross-process protocol under formal verification   *)
(* policy rule 1. It lands before `project-directory-index.ts`.            *)
(*                                                                         *)
(* Parties:                                                                *)
(*   disk       each directory's value: what a read of its `tau.json` and  *)
(*              `.tau/project.json` determines                             *)
(*   env        another program or tab changes a directory. The change     *)
(*              sends a fact (an observer record, a sibling notice, a poll *)
(*              diff) once the channel is armed, or, at most `MaxLost`     *)
(*              times, sends none: a tab that died between its write and   *)
(*              its notice, an observer that stopped                       *)
(*   transit    facts sent and not yet applied, a set: delivered in any    *)
(*              order, and up to `MaxRepeats` times twice                  *)
(*   authority  arms its channels, reads dirty directories (a pass, a      *)
(*              probe, an operation's own check), audits clean ones, and   *)
(*              writes directories itself through its provider             *)
(*   index      per directory a value or unknown, an evidence counter and  *)
(*              a dirty flag                                               *)
(*                                                                         *)
(* A reader takes the directory's counter before its first I/O and         *)
(* installs what it read as clean only if the counter has not moved and no *)
(* write of its own is in flight on the directory (A2 f). The value a read *)
(* captures is the disk's when it starts; a change during the read moves   *)
(* the counter once its fact is applied, and is exempt from the safety     *)
(* property while it is in transit. A read that fails (an I/O error other  *)
(* than not-found) installs nothing and is the same as one whose counter   *)
(* moved, so it is not a separate action.                                  *)
(*                                                                         *)
(* Knobs, each a witness of one rule:                                      *)
(*   ClearRule  "versioned" (A2 f), or "unconditional": a read clears the  *)
(*              directory whatever arrived while it ran (F5)               *)
(*   ArmOrder   "arm-first" (A2 e), or "read-first": the first read starts *)
(*              before the channel that would report a change is armed     *)
(*              (F4, the poll's baseline)                                  *)
(*   TapOrder   "before" (A2 a): the provider tap marks the directory when *)
(*              a write is issued and again when it settles, and refuses   *)
(*              an install while it is in flight; or "after": the write is *)
(*              heard only when it settles, as the change bus reports it   *)
(*              (F2, own writes)                                           *)
(*   AuditOn    the audit re-reads clean directories with no evidence (A4) *)
(*   InstallRule "monotone": an install leaves the counter where it is;   *)
(*              "reset": an install puts it back to its floor, so a slower *)
(*              reader that took the old floor installs older bytes (the   *)
(*              review's M1)                                               *)
(*                                                                         *)
(* Several readers may read one directory at once (`Readers`): a pass, a   *)
(* probe, an operation's own check and the audit do not wait for each      *)
(* other.                                                                  *)
(*                                                                         *)
(* Untimed: the poll period, the freshness window, the audit interval and  *)
(* timestamps are below the model. The racy-timestamp guard is checked by  *)
(* the differential test's 2 s granularity fixture instead.                *)
(***************************************************************************)
\* FW2 (2026-11-26): first version, before `packages/filesystem/src/project-directory-index.ts`. Its conformance
\* adapter is the differential test `project-directory-index.differential.test.ts`, which replays generated evidence
\* schedules against the index and checks `CleanIsCurrent` after every step.
\* FW2 acceptance tests (2026-11-26): `project-directory-index.ts` bounds `dirty` by the entries a root holds whether or
\* not its names are listed (A5), and orders its members; the protocol, every action and every verdict are unchanged.
\* D5 boundary (2026-11-26): the index keeps an opaque reading and looks only at its `kind`; the reading types and
\* their manifest vocabulary move back to `project-directories.ts`. Types only: every action and verdict is unchanged.
\* FW2 review M1 (2026-11-26): several readers per directory (`Readers`), and `InstallRule`. The index lowered a
\* directory's counter when it installed, so a slower reader that captured the old counter installed older bytes after
\* a faster reader installed newer ones; `reset-on-install` records that as a witness of `CleanIsCurrent`, and the
\* index now keeps every counter monotone. Every earlier configuration keeps its verdict with two readers.
\* FW2 re-review (2026-11-26): a read repairs `lost` when no other read of the directory in flight holds an older
\* capture, so overlapping audits that all read the disk as it is clear it, and `Quiescent` includes `lost = {}` again.
\* `target-lost-wide` (nightly) checks `target-lost` with the own write and the repeated fact back in.
\* FW3 (2026-11-26): `probe` and the permanent delete's probes are reads of a directory with evidence (`ReadStart`,
\* `ReadEnd`): a probe takes the directory's counter before its reads and installs a held reading only under the clear
\* rule; a reading it cannot install (no identity record, a legacy manifest) marks an entry it contradicts, as any
\* authority read does. `locationsOf` only reads the index. A fresh listing of a root's names compares and unlists, as
\* the sweep's does. The removal takes the manifest before the identity record, which no action models. Every action
\* and verdict is unchanged. Re-pinned again after the probe's helpers took their arguments as records (lint only).
\* FW3 review (2026-11-26): a probe installs a held reading only under a name the root's listing holds exactly, so a
\* locator spelled another way on a case-folding volume never adds a name (`ReadEnd` installs for the directory it
\* read); a surviving copy is checked against a fresh listing of its root, which compares and unlists as the sweep's
\* does. The removal takes the manifest first and finishes a directory whose identity record names the id; no action
\* models it. Every action and verdict is unchanged.
\* FW3 re-review (2026-11-27): the probe's install guard asks the index whether the root's names hold the directory
\* (`hasName`); a same-root surviving copy is listed, one in another root or found by the sweep is not. Reads only;
\* every action and verdict is unchanged.
\* FW4 (2026-11-27, I/O lanes): a full read, the audit, a snapshot poll and the orphan sweep issue their provider calls
\* through the background lane, and a sole copy's sweep through its own window (`io-scheduler.ts`); the registry counts
\* interactive calls and gates background ones at the provider call, below every lock. A read still takes its capture
\* before its first call is issued and a write's tap still fires before its bytes move, so the lane only delays a
\* `ReadStart`'s I/O or a write, which the model already lets interleave arbitrarily (untimed). Every action and verdict
\* is unchanged.
\* FW4 stall deadline (2026-11-27, coordinator ruling): a background call in flight past 5 s releases its slot and a
\* root with stalled calls is admitted one call at a time; the snapshot walk names its root to the lane. Timing only:
\* every action and verdict is unchanged.
\* FW4 review (2026-11-27): a background operation ages once, a lock-holding sweep is promoted, sweep and interactive
\* calls stall too, a stalling root's deadline doubles and it holds at most four stalled calls; a read's writes under
\* the identity's locks go through the interactive provider; a warm pass's evidence reads are 16 wide and its
\* unretained re-reads background; the audit counts a names mismatch only for a listing it installed. Reads keep
\* their capture before their first call and the tap still fires before a write. The index keeps which dirty
\* directories are dirty only because the budget did not retain them (`unretained`), which evidence or an install
\* clears; it moves no counter. Every action and verdict is unchanged.
\* FW4 re-review (2026-11-27): an operation ages only while interactive calls hold it back, a disposed root's lane is
\* forgotten and its queued calls cancelled, a call stalled past the longest deadline stops holding its root's ceiling,
\* and a background orphan sweep waits once for the lane before it takes its lock. Timing and cancellation only: every
\* action and verdict is unchanged.
\* FW4 re-verification (2026-11-27): a call releases into the lane that admitted it, the sweep's pre-lock wait is the
\* discovery lane's and maps its failure to `unknown`, aging restarts after a quiet period, and a hung root's probes
\* back off to one per 10 minutes. Timing only: every action and verdict is unchanged.
\* Staging path (2026-11-27): `project-directories.ts` names the storage root's import staging `.tau/staging/` instead
\* of `.tau-staging/` (taucad/tau#2909), in a comment only. Discovery still skips every dot-named root entry; no action
\* or verdict changes.
\* FW5 (2026-11-27, scoped invalidation): the permanent delete forgets only the Project Indexes that read or hold the
\* removed directory (`ProjectIndexes.forgetRemovedDirectory`) instead of every one. Project Indexes are not the
\* discovery index; the delete's probes, removal order, discovery taps and notices are untouched. Every action and
\* verdict is unchanged.
\* FW5 review (2026-11-27): after the removal the permanent delete also publishes the removed directory as deleted at
\* each logical path a current mount gives it, attributed to that mount, beside the unchanged root summary and notices.
\* A local change event, not evidence the index takes: every action and verdict is unchanged.
\* FW5 re-verification (2026-11-27): a permanent delete reads whether the directory is gone in its settle step, before
\* its notices instead of after them, and publishes it as deleted only then; a removal that threw or left the
\* directory records no removal, and its views hear it changed. The version is still taken before the check and the
\* install is unchanged, and the publication takes one object argument: every action and verdict is unchanged.
\* FW5 re-verification (2026-11-27): a permanent delete whose closing check throws rejects with that error, so a
\* lapsed permission stays workspace-unavailable. Error reporting only: every action and verdict is unchanged.
\* Write seam (2026-11-30, STO-25 E1a): `project-directories.ts` makes its manifest, identity, creation, husk and
\* removal writes inside an in-memory write scope (`write-seam.ts`), and the commit's file modes in one. The same
\* provider calls in the same order, through the same tap: every action and verdict is unchanged.
\* Write seam review (2026-11-30): those scopes' comments say which are outside by path rule, and the checked write
\* reads `writeFileChecked` once. The same provider calls: every action and verdict is unchanged.
\* Trust rows and marks (2026-11-30, STO-25 E1a sub-lane 2): the husk and project removals' scopes carry the origin
\* `remove-root`, which drops the root's rows and marks from the trust table, and `provider-registry.ts` hands an OPFS
\* provider the path policy (its `trustPolicy`) that binds it to that table. A bound provider's first versioned write in
\* a directory reads, or makes, `<dir>/.tau/index/root-id` through the same tap: inside `.tau/index`, not evidence the
\* index takes. Every action and verdict is unchanged.
\* Writer table (2026-12-01, STO-25 E1a sub-lane 6): a staged import's placement opens one write scope over its paths,
\* and its folder and move batches and its file modes run under it instead of each opening its own. The same provider
\* calls in the same order, through the same tap: every action and verdict is unchanged.
\* Branded project id (2026-11-30, working copies W1): the identity record's `projectId` is now the `ProjectId` kind, so
\* `project-directories.ts` parses the minted candidate with `projectIdSchema` before it writes the record, as
\* `serializeProjectIdentity` already did. Types only: every action and verdict is unchanged.
\* Lost node host (2026-11-30, served-folder TS-2): when the node filesystem channel closes, `provider-registry.ts`
\* names the node roots whose providers it disposed, and `external-change-ingest.ts` releases each one's observation
\* and publishes it `unreachable` (Home is left as it is). A re-check admits it again through the existing path,
\* which colds the root's index (`cold(root, 'reset')`), so nothing the dead host reported is trusted. No new
\* evidence reaches the index: every action and verdict is unchanged.
\* Scoped writes (2026-12-01, STO-25 E1a): the adoption's manifest, each checked identity or manifest write, a pending
\* commit's batches and an in-place import's batches into a project directory are no longer labelled unscoped at the
\* write seam; only a batch wholly under `.tau/staging/` keeps the label. The label is in-memory scope metadata, read
\* by no provider and not by the discovery tap. The same provider calls in the same order, through the same tap:
\* every action and verdict is unchanged.
EXTENDS Naturals, FiniteSets

CONSTANTS Dirs,         \* project directories: the immediate children of one root
          Values,       \* what a read of a directory can determine
          MaxChanges,   \* changes by another program or tab that send a fact
          MaxLost,      \* changes that send none
          MaxWrites,    \* this authority's own writes
          MaxRepeats,   \* facts delivered twice
          ClearRule,    \* "versioned" or "unconditional"
          ArmOrder,     \* "arm-first" or "read-first"
          TapOrder,     \* "before" or "after"
          AuditOn,      \* the audit runs
          Readers,      \* readers that may read one directory at once
          InstallRule   \* "monotone" or "reset"

ASSUME /\ Dirs # {} /\ Cardinality(Values) >= 2
       /\ \A b \in {MaxChanges, MaxLost, MaxWrites, MaxRepeats} : b \in Nat
       /\ ClearRule \in {"versioned", "unconditional"}
       /\ ArmOrder \in {"arm-first", "read-first"}
       /\ TapOrder \in {"before", "after"}
       /\ AuditOn \in BOOLEAN
       /\ Readers # {}
       /\ InstallRule \in {"monotone", "reset"}

Unknown == "unknown"
\* No read in flight. A read is a record either way, so TLC never compares a record with a string.
NoRead == [on |-> FALSE, val |-> Unknown, ver |-> 0]

VARIABLES
  disk,     \* each directory's value on storage
  idx,      \* each directory's value in the index, or Unknown
  ver,      \* each directory's evidence counter
  dirty,    \* directories with evidence since they were read
  transit,  \* facts sent and not yet applied
  reading,  \* each directory's reads in flight, one per reader: the value and counter each captured, or NoRead
  armed,    \* the observer, the notice subscription and the poll baseline are in place
  writing,  \* each directory's own write: "idle", "issued", or "landed" before it settles
  lost,     \* ghost: directories whose last change sent no fact and that no read has repaired; a read repairs it only
            \* when no other read of the directory in flight holds an older capture, which could install after it
  n         \* bounds

vars == <<disk, idx, ver, dirty, transit, reading, armed, writing, lost, n>>

Init ==
  /\ disk \in [Dirs -> Values]
  /\ idx = [d \in Dirs |-> Unknown]
  /\ ver = [d \in Dirs |-> 0]
  /\ dirty = Dirs
  /\ transit = {}
  /\ reading = [d \in Dirs |-> [r \in Readers |-> NoRead]]
  /\ armed = FALSE
  /\ writing = [d \in Dirs |-> "idle"]
  /\ lost = {}
  /\ n = [change |-> 0, lost |-> 0, write |-> 0, repeat |-> 0]

\* Evidence about d: its counter moves and it is dirty.
Mark(d) == /\ ver' = [ver EXCEPT ![d] = @ + 1]
           /\ dirty' = dirty \cup {d}

-----------------------------------------------------------------------------
(* The environment *)

\* Another program or tab changes d. Once the channel is armed the change sends a fact.
Change(d) ==
  /\ n.change < MaxChanges
  /\ n' = [n EXCEPT !.change = @ + 1]
  /\ \E v \in Values \ {disk[d]} : disk' = [disk EXCEPT ![d] = v]
  /\ transit' = IF armed THEN transit \cup {d} ELSE transit
  /\ UNCHANGED <<idx, ver, dirty, reading, armed, writing, lost>>

\* A change whose fact is lost.
ChangeLost(d) ==
  /\ n.lost < MaxLost
  /\ n' = [n EXCEPT !.lost = @ + 1]
  /\ \E v \in Values \ {disk[d]} : disk' = [disk EXCEPT ![d] = v]
  /\ lost' = lost \cup {d}
  /\ UNCHANGED <<idx, ver, dirty, transit, reading, armed, writing>>

\* A fact is applied: d is marked. It may stay in transit and be applied again.
Deliver(d) ==
  /\ d \in transit
  /\ Mark(d)
  /\ \/ /\ transit' = transit \ {d}
        /\ n' = n
     \/ /\ n.repeat < MaxRepeats
        /\ transit' = transit
        /\ n' = [n EXCEPT !.repeat = @ + 1]
  /\ UNCHANGED <<disk, idx, reading, armed, writing, lost>>

-----------------------------------------------------------------------------
(* The authority *)

\* The root's observer, the notice subscription and the poll baseline are put in place.
Arm ==
  /\ ~armed
  /\ armed' = TRUE
  /\ UNCHANGED <<disk, idx, ver, dirty, transit, reading, writing, lost, n>>

CanRead(d, r) == /\ armed \/ ArmOrder = "read-first"
                 /\ ~reading[d][r].on

Capture(d, r) == reading' = [reading EXCEPT ![d][r] = [on |-> TRUE, val |-> disk[d], ver |-> ver[d]]]

\* A read of a directory with evidence: a pass, a probe, an operation's own check.
ReadStart(d, r) ==
  /\ CanRead(d, r)
  /\ d \in dirty
  /\ Capture(d, r)
  /\ UNCHANGED <<disk, idx, ver, dirty, transit, armed, writing, lost, n>>

\* The audit: a read of a clean directory that no evidence asked for (A4).
Audit(d, r) ==
  /\ AuditOn
  /\ CanRead(d, r)
  /\ d \notin dirty
  /\ Capture(d, r)
  /\ UNCHANGED <<disk, idx, ver, dirty, transit, armed, writing, lost, n>>

\* What the read captured is installed as clean only under the clear rule. A tap that hears a write only when it
\* settles cannot know that one is in flight.
Installs(d, r) ==
  \/ ClearRule = "unconditional"
  \/ /\ reading[d][r].ver = ver[d]
     /\ TapOrder = "after" \/ writing[d] = "idle"

\* An install leaves the counter where it is; the "reset" rule puts it back to its floor, 0.
ReadEnd(d, r) ==
  /\ reading[d][r].on
  /\ IF Installs(d, r)
       THEN /\ idx' = [idx EXCEPT ![d] = reading[d][r].val]
            /\ dirty' = dirty \ {d}
            /\ lost' = IF /\ reading[d][r].val = disk[d]
                           /\ \A o \in Readers \ {r} : reading[d][o].on => reading[d][o].val = disk[d]
                        THEN lost \ {d} ELSE lost
            /\ ver' = IF InstallRule = "reset" THEN [ver EXCEPT ![d] = 0] ELSE ver
       ELSE UNCHANGED <<idx, dirty, lost, ver>>
  /\ reading' = [reading EXCEPT ![d][r] = NoRead]
  /\ UNCHANGED <<disk, transit, armed, writing, n>>

\* This authority writes d through the provider the registry hands out. "before": the tap marks d before the call is
\* issued; "after": nothing hears it yet.
WriteIssued(d) ==
  /\ n.write < MaxWrites
  /\ writing[d] = "idle"
  /\ n' = [n EXCEPT !.write = @ + 1]
  /\ writing' = [writing EXCEPT ![d] = "issued"]
  /\ IF TapOrder = "before" THEN Mark(d) ELSE UNCHANGED <<ver, dirty>>
  /\ UNCHANGED <<disk, idx, transit, reading, armed, lost>>

\* The bytes land, at some moment inside the call.
WriteLanded(d) ==
  /\ writing[d] = "issued"
  /\ \E v \in Values \ {disk[d]} : disk' = [disk EXCEPT ![d] = v]
  /\ writing' = [writing EXCEPT ![d] = "landed"]
  /\ UNCHANGED <<idx, ver, dirty, transit, reading, armed, lost, n>>

\* The call settles and the tap marks d.
WriteSettled(d) ==
  /\ writing[d] = "landed"
  /\ writing' = [writing EXCEPT ![d] = "idle"]
  /\ Mark(d)
  /\ UNCHANGED <<disk, idx, transit, reading, armed, lost, n>>

-----------------------------------------------------------------------------

EnvNext == \E d \in Dirs : Change(d) \/ ChangeLost(d) \/ Deliver(d)

AuthorityNext ==
  \/ Arm
  \/ \E d \in Dirs, r \in Readers : ReadStart(d, r) \/ Audit(d, r) \/ ReadEnd(d, r)
  \/ \E d \in Dirs : \/ WriteIssued(d) \/ WriteLanded(d) \/ WriteSettled(d)

Next == EnvNext \/ AuthorityNext

Spec == Init /\ [][Next]_vars

\* The authority's actions and the delivery of a fact already sent are fair; the environment's changes and the
\* person's writes are not.
Fairness ==
  /\ WF_vars(Arm)
  /\ \A d \in Dirs : /\ WF_vars(Deliver(d))
                     /\ \A r \in Readers : WF_vars(ReadStart(d, r)) /\ WF_vars(Audit(d, r)) /\ WF_vars(ReadEnd(d, r))
                     /\ WF_vars(WriteLanded(d)) /\ WF_vars(WriteSettled(d))

LiveSpec == Spec /\ Fairness

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
  /\ disk \in [Dirs -> Values]
  /\ idx \in [Dirs -> Values \cup {Unknown}]
  /\ ver \in [Dirs -> Nat]
  /\ dirty \subseteq Dirs /\ transit \subseteq Dirs /\ lost \subseteq Dirs
  /\ \A d \in Dirs, r \in Readers :
       reading[d][r] = NoRead \/ (reading[d][r].on /\ reading[d][r].val \in Values /\ reading[d][r].ver \in Nat)
  /\ armed \in BOOLEAN
  /\ writing \in [Dirs -> {"idle", "issued", "landed"}]

\* S12, first half (index-contract review A2). A directory that is not dirty, not being read, has no fact in transit
\* and whose last change was not lost holds in the index what storage holds.
CleanIsCurrent ==
  \A d \in Dirs : (d \notin dirty /\ (\A r \in Readers : ~reading[d][r].on) /\ d \notin transit /\ d \notin lost)
                   => idx[d] = disk[d]

\* S12, second half (A4). Under weak fairness of delivery, the reads and the audit, once the bounded environment is
\* quiet the index comes to hold storage, a lost fact included. Quiescence: `Quiescent`.
Quiescent == dirty = {} /\ transit = {} /\ lost = {}
EventuallyCurrent == <>[](Quiescent /\ \A d \in Dirs : idx[d] = disk[d])

=============================================================================
