---
agent-host: patch
---

`@taucad/agent-host/wire` now re-exports `RunId`, `runIdSchema` and `generateRunId` from `@taucad/project-core/chat-history-id`, which declares them. The kind, its format and its mint are unchanged, so no caller changes; a package that names a run without the agent host now imports the same kind from the project core.
