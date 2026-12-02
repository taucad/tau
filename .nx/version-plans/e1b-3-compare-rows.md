---
revisions: minor
---

A checkout's comparison is answered from the trust table's rows wherever trust is on (STO-25 E1b-3). With trust off, which is still the default, nothing changes.

- **Row path.** `captureTree` takes the row path only when the view has the trust rule (`trustedEntries`) and the provider reports no file modes (OPFS). Every other view runs today's comparison unchanged.
- **Answered row.** When a checkout's answered row still holds, the comparison reads nothing and builds no tree. It holds only for the same checkout, epoch, head, rules fingerprint, ignore context and root version, with every path trusted, and with the digest of the entries it was answered over unchanged.
- **Tree from ids.** Otherwise the tree id is derived from the rows' ids, with no file read:
  - a small file's entry is its blob id;
  - a large file's entry is the blob of the LFS pointer built from its SHA-256 and size;
  - the same paths are left out as a capture leaves out, and the head's modes are used.
- **Measures and reads.** Paths whose rows lack the ids they need are measured once. An attributes file, or a pointer-sized tracked file, is read from the object store when its row's id is the head's, and from disk otherwise. If one round of measures and reads cannot answer, the comparison captures as today, and it never loops.
- **Keeping the answer.** The answer is kept as the checkout's answered row once every path in it is trusted.
- **Old record.** The first measured pass in each epoch removes the old `.git/tau-compare-<checkout>.json` record. The row path never reads it.
- **Failed writes.** Paths a failed tree write could not verify are measured before their rows are trusted again, and no answered row is taken or kept over them. This is session-local: another session or tab trusts the ids that write recorded until the table voids them itself (ruling 27, fact 1, still open).
- **No head listing.** A port that lists no head tree keeps today's capture, which takes the head's modes from its tree.
- **Counters.** `compare.trusted` and `compare.measured` are now counted.
- **Ignore rules.** Only paths the head does not track are asked about by name, since a tracked path is never ignored.
- **Tree-id memo.** The memo answers a tree id from each file's mode and blob id alone (`treeIdOfEntries`), through the same directory slots as a captured tree.
