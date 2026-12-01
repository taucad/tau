---
filesystem: patch
---

An OPFS replace whose `move()` throws after it emptied or removed the target, as Firefox's can, no longer deletes its staged copy while the writer is alive. The staged file is removed only when the target is still as the move found it; otherwise it is kept, the write fails with `EIO`, and its mark stays open so the realm's next record completes the replace from the staged copy or flags the path.

Completing a replace from its staged sibling tells which end of a refused move was gone by looking at each: `absent` only when the staged file itself is gone, `parent-gone` only when the target's directory is, and a refusal (the path left undecided) when both are still there, as after a parent removed and made again.

Recovery records a target that was written after it found the target empty only when it holds the noted new bytes. Matching the old version's row on size and mtime alone no longer drops the staged sibling: the path is flagged and the sibling kept.

A replace whose new content is empty, and which left an empty target and no staged sibling, is recorded as whole rather than flagged.

A staged copy a failed move kept is removed once the realm's recovery settles its mark (a retry or another write overtook it, or it was found whole or unchanged), under the path's tokens; one a flag keeps stays. Before, it was named nowhere once its mark went, and every later sweep kept it.

After a move fails that way, the write's debt is settled at once: the replace is completed from the staged copy under the path's tokens, as soon as they are free (the writer's own lock set is released first), so the path does not read emptied until the realm's next record. Open editors and the Project Index are told of the completed replace (see `filesystem-observe-recovery`).

An OPFS batch write of 8 MiB or more over an existing file now notes its staged copy on its mark, as an edit does, so a move that fails part way is completed from that copy instead of the emptied target being recorded as an empty file. A file the batch created is not noted: when its move fails, its staged copy and the empty file it was created as are removed, and the entry stays `failed`, also when the move already took that empty file. Recovery of a write that left its path emptied or absent with nothing noted, by a dead realm (a Firefox kill inside `createWritable` empties its target) or by this realm's own write that threw or whose batch entry was answered `uncertain`, flags the path instead of recording it as whole. A path with no row and no file, a write the realm saw resolve, and a batch entry refused as `failed` are not flagged.

Recovery never moves an older kept copy over a path that a later open mark names (a later write, acknowledged but not yet recorded, that emptied or removed it): the path is flagged and the copy kept. Settling the rest of a realm's own mark keeps every staged copy a flag names. A batch entry answered `uncertain` whose move kept a staged copy is completed once its tokens are free, as a write that threw is. A recorded empty file left absent by an unnoted write is flagged, as a non-empty one is.

Recovery reads the mark owner's flags again under the path tokens before it removes or names as removable a mark's staged copies, so a copy that another pass flagged meanwhile (another of this realm's passes, or another tab's sweep of the same dead realm) is kept, and a debt that pass already settled is skipped. A kept copy's debt is also settled once its tokens free when the batch's record fails or the write throws after the batch.
