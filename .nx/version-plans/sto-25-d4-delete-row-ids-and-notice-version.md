---
filesystem: minor
---

The rows' ids and the change notice's version are deleted (STO-25 D4, operator ruling R-1). They were written on every tree write, checked write and import placement and sent on single-root notices, but with trust from rows deleted nothing read them. The write seam, its marks, notes, rows, tombstones and flags, recovery, the canary and its epoch, and a checked write's `sha256` result are unchanged. Rows an earlier build stored with `ids` or `heldIds` still read and recover; the next record of their path writes them without those fields (no schema change).

Breaking:

- The exported type `RowIds` is removed.
- `ChangeNotice` no longer declares `version`, and `CrossTabCoordinator.notifyChanges` no longer takes its options argument. A notice an older tab sends with a version is still delivered, without it.
- A changeset's `Symbol.for('tau.fs.entry.ids')` entry ids are no longer read, and a changeset receipt no longer carries `Symbol.for('tau.fs.receipt.recordedVersion')`.
