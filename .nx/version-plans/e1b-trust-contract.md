---
filesystem: minor
---

Declare the E1b trust-from-rows contract (STO-25), with no behaviour change. `RootedFileSystem` gains five optional members, `trustedEntries`, `measure`, `answered`, `keepAnswered` and `flagged`, which every view leaves undefined until the trust switch is built. `ChangeNotice` gains an optional `version`, the committed root version, which nothing sets yet; a notice without it still parses. `workerTimingCounters` gains `compare.trusted`, `compare.measured` and `trust.measure-refused`, which nothing counts yet. `WorkspaceFileService` takes an internal `trust` option, `'off'` by default and unused. The trust table's rows, marks and `roots` records may carry ids, operations and answered rows; its protocol and its IndexedDB version stay 1.
