---
revisions: minor
---

`@taucad/revisions` names revisions and trees by their kinds (branded ids ID3): every revision id field of the machines, events, actor inputs and outputs, port and verbs is a `RevisionId`, and every tree id a `TreeId`, parsed where git or a stored record hands one over. `revisionBranchName(value)` and `revisionId(value)` throw a `ZodError` rather than a `TypeError` for a value that is not one. A stored compare record or lease record whose tree or head id does not parse is read as no record, so one bad record never fails the rest. A machine output that carried an empty string for "no revision" or "no tree" (`SyncHold.revisionId`, the restore plan's and branch switch's `treeId`) now leaves the field undefined. `CheckoutWriteRevisionActorOutput` names the output of the injected `writeRevision` actor.
