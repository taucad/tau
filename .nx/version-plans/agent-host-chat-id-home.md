---
agent-host: patch
---

`@taucad/agent-host/wire` now re-exports `ChatId`, `chatIdSchema` and `generateChatId` from `@taucad/project-core/chat-id`, which declares them, and the package depends on `@taucad/project-core`. The kind, its format and its mint are unchanged, so no caller changes; a package that names a chat without the agent host now imports the same kind from the project core.
