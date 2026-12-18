---
project-core: minor
---

`@taucad/project-core/shell-execution-id` is a new subpath (branded ids ID9). It declares `ShellExecutionId` and `shellExecutionIdSchema`: one prepared shell execution, a UUID (exactly the set `z.uuid()` admits) that a contained shell provider mints before any process exists. A turn lease reads the executions it holds with `parseLeasedShellExecutionName`, which returns a `LeasedShellExecutionName`: a shell execution id, or a `LegacyShellExecutionId` for any other text of 1 to 8192 characters, the lease's earlier rule, so no lease that read before stops reading.
