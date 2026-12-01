---
revisions: minor
---

Derive a checkout's comparison from the trust table's rows (STO-25 E1b-3, the pure part), with no behaviour change: nothing calls it until the comparison is wired.

- The tree-id memo answers a tree id from each file's mode and blob id alone (`treeIdOfEntries`), through the same directory slots as a captured tree, and refuses an id that is not in the store's format.
- `treeIdFromEntries` (internal) gives the tree id a capture and the clean step would reach for the same files, from their rows' ids and without reading a byte: a small path's entry is its blob id, a large one's the blob of the LFS pointer built from its SHA-256 and size, with the same paths left out, the head's modes (else `100644`) and the head's representation of unchanged content kept. Where the ids cannot decide, it names the paths to measure or to read instead of guessing. A random-checkout property test holds it equal to the full walk.
- `answeredHolds` (internal) says whether a checkout's answered row still answers: the same checkout, epoch, head, rules fingerprint and ignore context, the root's version still the row's, and every path trusted. The empty tree id a stopped comparison returns never holds.
