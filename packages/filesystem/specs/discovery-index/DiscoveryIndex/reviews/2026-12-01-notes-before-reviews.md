Moved from the notes above `EXTENDS` in `DiscoveryIndex.tla` by `formal review-notes`.

```text
FW2 (2026-11-26): first version, before `packages/filesystem/src/project-directory-index.ts`. Its conformance
adapter is the differential test `project-directory-index.differential.test.ts`, which replays generated evidence
schedules against the index and checks `CleanIsCurrent` after every step.
FW2 acceptance tests (2026-11-26): `project-directory-index.ts` bounds `dirty` by the entries a root holds whether or
not its names are listed (A5), and orders its members; the protocol, every action and every verdict are unchanged.
D5 boundary (2026-11-26): the index keeps an opaque reading and looks only at its `kind`; the reading types and
their manifest vocabulary move back to `project-directories.ts`. Types only: every action and verdict is unchanged.
FW2 review M1 (2026-11-26): several readers per directory (`Readers`), and `InstallRule`. The index lowered a
directory's counter when it installed, so a slower reader that captured the old counter installed older bytes after
a faster reader installed newer ones; `reset-on-install` records that as a witness of `CleanIsCurrent`, and the
index now keeps every counter monotone. Every earlier configuration keeps its verdict with two readers.
FW2 re-review (2026-11-26): a read repairs `lost` when no other read of the directory in flight holds an older
capture, so overlapping audits that all read the disk as it is clear it, and `Quiescent` includes `lost = {}` again.
`target-lost-wide` (nightly) checks `target-lost` with the own write and the repeated fact back in.
FW3 (2026-11-26): `probe` and the permanent delete's probes are reads of a directory with evidence (`ReadStart`,
`ReadEnd`): a probe takes the directory's counter before its reads and installs a held reading only under the clear
rule; a reading it cannot install (no identity record, a legacy manifest) marks an entry it contradicts, as any
authority read does. `locationsOf` only reads the index. A fresh listing of a root's names compares and unlists, as
the sweep's does. The removal takes the manifest before the identity record, which no action models. Every action
and verdict is unchanged. Re-pinned again after the probe's helpers took their arguments as records (lint only).
FW3 review (2026-11-26): a probe installs a held reading only under a name the root's listing holds exactly, so a
locator spelled another way on a case-folding volume never adds a name (`ReadEnd` installs for the directory it
read); a surviving copy is checked against a fresh listing of its root, which compares and unlists as the sweep's
does. The removal takes the manifest first and finishes a directory whose identity record names the id; no action
models it. Every action and verdict is unchanged.
FW3 re-review (2026-11-27): the probe's install guard asks the index whether the root's names hold the directory
(`hasName`); a same-root surviving copy is listed, one in another root or found by the sweep is not. Reads only;
every action and verdict is unchanged.
FW4 (2026-11-27, I/O lanes): a full read, the audit, a snapshot poll and the orphan sweep issue their provider calls
through the background lane, and a sole copy's sweep through its own window (`io-scheduler.ts`); the registry counts
interactive calls and gates background ones at the provider call, below every lock. A read still takes its capture
before its first call is issued and a write's tap still fires before its bytes move, so the lane only delays a
`ReadStart`'s I/O or a write, which the model already lets interleave arbitrarily (untimed). Every action and verdict
is unchanged.
FW4 stall deadline (2026-11-27, coordinator ruling): a background call in flight past 5 s releases its slot and a
root with stalled calls is admitted one call at a time; the snapshot walk names its root to the lane. Timing only:
every action and verdict is unchanged.
FW4 review (2026-11-27): a background operation ages once, a lock-holding sweep is promoted, sweep and interactive
calls stall too, a stalling root's deadline doubles and it holds at most four stalled calls; a read's writes under
the identity's locks go through the interactive provider; a warm pass's evidence reads are 16 wide and its
unretained re-reads background; the audit counts a names mismatch only for a listing it installed. Reads keep
their capture before their first call and the tap still fires before a write. The index keeps which dirty
directories are dirty only because the budget did not retain them (`unretained`), which evidence or an install
clears; it moves no counter. Every action and verdict is unchanged.
FW4 re-review (2026-11-27): an operation ages only while interactive calls hold it back, a disposed root's lane is
forgotten and its queued calls cancelled, a call stalled past the longest deadline stops holding its root's ceiling,
and a background orphan sweep waits once for the lane before it takes its lock. Timing and cancellation only: every
action and verdict is unchanged.
FW4 re-verification (2026-11-27): a call releases into the lane that admitted it, the sweep's pre-lock wait is the
discovery lane's and maps its failure to `unknown`, aging restarts after a quiet period, and a hung root's probes
back off to one per 10 minutes. Timing only: every action and verdict is unchanged.
Staging path (2026-11-27): `project-directories.ts` names the storage root's import staging `.tau/staging/` instead
of `.tau-staging/` (taucad/tau#2909), in a comment only. Discovery still skips every dot-named root entry; no action
or verdict changes.
FW5 (2026-11-27, scoped invalidation): the permanent delete forgets only the Project Indexes that read or hold the
removed directory (`ProjectIndexes.forgetRemovedDirectory`) instead of every one. Project Indexes are not the
discovery index; the delete's probes, removal order, discovery taps and notices are untouched. Every action and
verdict is unchanged.
FW5 review (2026-11-27): after the removal the permanent delete also publishes the removed directory as deleted at
each logical path a current mount gives it, attributed to that mount, beside the unchanged root summary and notices.
A local change event, not evidence the index takes: every action and verdict is unchanged.
FW5 re-verification (2026-11-27): a permanent delete reads whether the directory is gone in its settle step, before
its notices instead of after them, and publishes it as deleted only then; a removal that threw or left the
directory records no removal, and its views hear it changed. The version is still taken before the check and the
install is unchanged, and the publication takes one object argument: every action and verdict is unchanged.
FW5 re-verification (2026-11-27): a permanent delete whose closing check throws rejects with that error, so a
lapsed permission stays workspace-unavailable. Error reporting only: every action and verdict is unchanged.
Write seam (2026-11-30, STO-25 E1a): `project-directories.ts` makes its manifest, identity, creation, husk and
removal writes inside an in-memory write scope (`write-seam.ts`), and the commit's file modes in one. The same
provider calls in the same order, through the same tap: every action and verdict is unchanged.
Write seam review (2026-11-30): those scopes' comments say which are outside by path rule, and the checked write
reads `writeFileChecked` once. The same provider calls: every action and verdict is unchanged.
Trust rows and marks (2026-11-30, STO-25 E1a sub-lane 2): the husk and project removals' scopes carry the origin
`remove-root`, which drops the root's rows and marks from the trust table, and `provider-registry.ts` hands an OPFS
provider the path policy (its `trustPolicy`) that binds it to that table. A bound provider's first versioned write in
a directory reads, or makes, `<dir>/.tau/index/root-id` through the same tap: inside `.tau/index`, not evidence the
index takes. Every action and verdict is unchanged.
Writer table (2026-12-01, STO-25 E1a sub-lane 6): a staged import's placement opens one write scope over its paths,
and its folder and move batches and its file modes run under it instead of each opening its own. The same provider
calls in the same order, through the same tap: every action and verdict is unchanged.
Branded project id (2026-11-30, working copies W1): the identity record's `projectId` is now the `ProjectId` kind, so
`project-directories.ts` parses the minted candidate with `projectIdSchema` before it writes the record, as
`serializeProjectIdentity` already did. Types only: every action and verdict is unchanged.
```

```sha256
247c172ab2ec2af89e016215246e49450d800b8a06d4a4b3378d8e7f2ea82b95  external-change-ingest.ts
6532ece850190be53eba26068fe5d26516bcc64f374f918e9deec658ded52c28  project-directories.ts
8e327d7e5c76394bf1e348e1967928431479daf9e94d65b4b3ceaf52223f1761  project-directory-index.ts
ed3f7c36316cdcbf416c428d61478d4b92d9e9d4ca62d5d6b43e0181554b4fec  provider-registry.ts
ebc68b16410668908d6db6ec1de960ce9be0f95f8943f8d3bc16793dc125538d  remote-changes.ts
```
