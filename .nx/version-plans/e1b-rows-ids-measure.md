---
filesystem: minor
---

Rows carry ids, and the trust table measures (STO-25 E1b-1).

- A recorded row carries the raw ids its writer handed the write seam: a tree write's entry ids, a checked save's `sha256`, or a placement's staged facts. A record without ids drops the old row's ids, and a tombstone never carries any.
- The trust table builds its measured record, its answered row and its keep: a measure records only at the epoch and row version its reader noted, under no open mark of the path or an ancestor, and never over a flagged row; it does not raise the root version. `AnsweredRow` gains a required `entries`, a digest of the trusted entries its tree id was computed from (a measure does not raise the root version, so the version alone cannot show a stale answer). A stored answered row is parsed with `checkoutIdSchema`, `treeIdSchema`, the revision id check and a non-empty `entries`, and one that fails to parse reads as none. An answered row is kept, as parsed, only while the root's version is still its own.
- A write scope tells its committed root versions once its record commits (`committed`), for the change notice. The seam hands out a provider's trust binding (`trustBindingOf`) and its root (`rootOf`), and the table reads one root's rows, marks, version and epoch in one transaction (`snapshot`), for the trust rule.
- A mark records what each path's write does. Recovery records a dead realm's finished delete, whose target is gone and that no other open mark overtook, as a removal rather than flagging it; an emptying write, and a mark that names no operation, stay flagged as before.
- Tombstones read as no file through `liveRows`. A record writes no row at a path that holds a directory, and a prefix's tombstone is written only once its removal is known to have run (its entry applied, or recovery finds nothing there), so a row on an ancestor always means its subtree was removed. A record that removes compacts the tombstones its root lists that no open mark naming a path is older than, reading only those rows. A mark that names a path now holding a directory stays undecided in recovery. A measure token may carry the root version it noted, and spellings a folded key makes one path keep an operation only when they agree.
- A large OPFS batch create whose move fails rejects `EIO` and leaves nothing behind.
