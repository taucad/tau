---
filesystem: minor
---

Trust from rows is deleted (STO-25 D3, operator ruling R-1). The trust rule and its switch ran only with the `trust` option on, which was off by default, so every read, comparison and tree-write precondition already took the path it takes now: the Project Index's racy guard, and a precondition that reads each path. The write seam, its marks, rows, tombstones and flags, recovery, the canary and its epoch are unchanged.

Breaking:

- The exported types `TrustAnswer`, `TrustedEntry`, `UntrustReason`, `MeasuredFile`, `FlaggedPath` and `AnsweredRow` are removed. `RowIds` stays.
- `RootedFileSystem` no longer declares the optional `trustedEntries`, `measure`, `answered`, `keepAnswered`, `flagged`, `confirmIds` and `voidIds`; no view defined them with trust off.
- `WorkspaceFileService` no longer takes the `trust` option and no longer has a `trust` getter.
- The worker-timings counters `compare.trusted`, `compare.measured`, `compare.listing-objects` and `trust.measure-refused` are no longer defined.
