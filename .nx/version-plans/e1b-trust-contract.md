---
filesystem: minor
project-core: minor
---

Declare the E1b trust-from-rows contract (STO-25), with no behaviour change.

- **`@taucad/filesystem`**: `RootedFileSystem` gains five optional members, `trustedEntries`, `measure`, `answered`, `keepAnswered` and `flagged`, which every view leaves undefined until the trust switch is built. Their types `TrustAnswer`, `TrustedEntry`, `UntrustReason`, `AnsweredRow`, `MeasuredFile`, `FlaggedPath` and `RowIds` are exported from the package root as types. `ChangeNotice` gains an optional `version`, the committed root version, which nothing sets yet; a notice without it still parses, and one with a malformed version is delivered unversioned. `workerTimingCounters` gains `compare.trusted`, `compare.measured` and `trust.measure-refused`, which nothing counts yet. `WorkspaceFileService` accepts an internal `trust` option, not yet read. The trust table's rows, marks and `roots` records may carry ids, operations and answered rows; its protocol and its IndexedDB version stay 1.
- **`@taucad/project-core`**: the `./checkout-id` subpath declares two branded id kinds, `CheckoutId` and `TreeId`, with their schemas `checkoutIdSchema` and `treeIdSchema` (TypeScript policy § 14), so the filesystem and the revision layer name a checkout and the tree it answered with one kind each.
