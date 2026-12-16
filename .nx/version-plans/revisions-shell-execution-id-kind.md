---
revisions: minor
---

`@taucad/revisions` names the shell executions a turn lease holds by their kind (branded ids ID9). `TurnLease.executionIds` is `readonly LeasedShellExecutionName[]` and `TurnExecutionInput.executionId` a `LeasedShellExecutionName` (from `@taucad/project-core/shell-execution-id`, re-exported as a type). A host names an execution as its lease record names it: the `ShellExecutionId` its shell provider minted, or an earlier name. Stored lease records read exactly as before: an execution held under a name that is not a UUID reads as a legacy execution, keeps its checkout held and can still be released; a record whose `executionIds` is not a list of distinct non-empty names still blocks the run rather than freeing its checkout.
