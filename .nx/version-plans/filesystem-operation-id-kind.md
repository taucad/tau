---
filesystem: minor
---

`@taucad/filesystem` names an import by its operation. **Breaking for typed callers:** `stageImport` takes an `OperationId` from `@taucad/project-core/operation-id`, and the calls that read, keep, release or remove a staging (`readStagedImport`, `releaseStagedImport`, `discardStagedImport`, `touchStagedImport`, `sweepStagedImports`, `importStagingDirectory`) and the staging of a pending project commit take a `StoredOperationId`, which also admits the names earlier builds gave stagings that are still on disk.
