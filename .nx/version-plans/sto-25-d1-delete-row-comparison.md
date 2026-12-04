---
revisions: minor
---

A checkout's comparison no longer has a path from trust rows (STO-25 D1, operator ruling R-1). The row path ran only when a view offered `trustedEntries`, which trust, off by default, never turned on, so every comparison already used the capture and comparison record it uses now.

Breaking:

- `RevisionPort.listTreeExcept` and its result type `RevisionTreeListingExcept` are removed. A host that implemented the optional method may drop it; nothing calls it. `listTree` is unchanged.
- The tree-id memo no longer builds a tree from blob ids alone (`treeIdOfEntries`, `treeObjectOfEntries`).
- The worker-timings counters `compare.trusted`, `compare.measured` and `compare.listing-objects` are no longer counted by revisions; they read 0.
- The revision effects no longer implement the tree write's `unverified` hook, whose only reader was the row path.
