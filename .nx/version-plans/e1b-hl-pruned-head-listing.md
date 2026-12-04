---
revisions: minor
filesystem: minor
---

A checkout's comparison from trust rows (STO-25 E1b-HL) now lists the head's tree pruned by subtree id instead of walking every tree object. Trust stays off by default, so nothing changes until it is turned on.

- **New optional port method.** `RevisionPort.listTreeExcept(id, known)` lists a revision's files like `listTree`, but skips any directory whose tree id equals the one `known` gives for its path (`''` is the root). It returns the files of the trees it read, the directories it skipped (`same`) and how many tree objects it read. The browser store implements it. A host may leave it out, and callers then use `listTree`.
- **Pruned head listing.** The row path builds a candidate tree from the trusted rows' ids and reads only the head trees whose id differs from the candidate's. Under each skipped directory the head's files are exactly the candidate's, because a tree id is the hash of its exact entries. A wrong candidate only costs reads; it never changes the answer. When the rows equal the head, only the commit is read. A store whose object format is not SHA-1, or a port without the method, still lists in full.
- **Listing order.** The listing is read after the trust rule's answer, which the candidate needs. An answered row that holds now reads no listing at all; before, the listing was started beside the rule.
- **Counter.** The worker-timings counter `compare.listing-objects` (in `@taucad/filesystem`) counts the head tree objects a pruned listing read: 0 when the rows are the head's.
- **Only checkout files.** The merged listing lists a candidate's entry under an equal tree only when it is a regular or executable file, as `listTree` does.
- **Tree-id memo.** `treeObjectOfEntries` returns the tree object graph built from blob ids alone, with every subtree's id.
