---
revisions: minor
---

A tree write verifies what it wrote and removed path by path, and its changesets carry the ids of what they write (STO-25 E1b-4).

- **No whole-checkout capture at the end of a write.** `createApplyTreeEffects` no longer captures the checkout to verify an apply: every write, not only a fill flush, reads back the paths it wrote (bytes, or a cloned object's size and receipt) and the paths it removed (no file may stand there). An edit to any other path during the write, including one the host's capture would refuse, no longer fails the write or its open. With trust off, the cut after a write reads its files again.
- **Entry ids on each changeset.** Each changeset a write sends to a checkout only Tau writes carries, under `Symbol.for('tau.fs.entry.ids')`, the raw ids of what its entries write by path: a file's blob id, hashed from the bytes it writes in the store's object format, or a sourced large object's SHA-256. The new optional dependency `objectFormat` names the format, and `createRevisionActors` passes the store's; without it the format is the one a deferred file's id is written in, and a write with neither carries no blob ids, so its rows measure. A checkout other programs write carries none. The key does not survive structured clone: a changeset posted across a realm arrives without ids.
