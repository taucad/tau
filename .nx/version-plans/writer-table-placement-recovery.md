---
filesystem: patch
---

Two more writers follow the STO-25 E1a writer table. An import's placement now runs its folders, moves and file modes under one write scope, so its paths are marked once and the scope's record writes their rows from what it placed, instead of counting each batch as unscoped. When an OPFS root opens, its undo of a crashed create now takes each path's lock only if it is free, as the staging sweep does, so opening a root never waits on a live writer: a held path is skipped and its record kept for a later start. That undo now runs before the dead realm's marks are recovered, and a dead realm with no staging directory has its marks recovered too, so the row recovery writes for the path records the removal.
