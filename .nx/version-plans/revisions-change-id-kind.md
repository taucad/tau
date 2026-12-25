---
revisions: minor
---

`@taucad/revisions` names a change by its kind (`ChangeId`, `changeIdSchema`): 32 letters, `k` to `z`, the reverse hex Jujutsu writes in a commit's `change-id` header. **Breaking:** `RevisionLogEntry.changeId`, `RevisionReceipt.changeId` and `RevisionRow.changeId` are optional and absent where a commit has no change id; they held an empty string before. A header that is not a change id, as another tool may write, reads as absent too, on `DecodedCommit.changeId` as well, and the revision still lists. `RevisionPort.changeId` answers a `ChangeId` or `undefined`.
