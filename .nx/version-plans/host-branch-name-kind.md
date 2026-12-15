---
host: minor
---

`@taucad/host` parses the branch names a revisions request names (branded ids ID3): `switch`, `discardBranch`, `mergeBranch` and `renameBranch`'s `branch`, `log`'s `branch` and `graph`'s `branches` are refused with `INVALID_REVISION_REQUEST` when git would refuse them as branch names. `history.log` and the CLI verbs' `log` take a `RevisionHistoryLogRequest`, whose `branch` is text parsed the same way.
