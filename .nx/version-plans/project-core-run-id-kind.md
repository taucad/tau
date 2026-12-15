---
project-core: minor
---

`@taucad/project-core/chat-history-id` declares the run id kind (branded ids ID3): `RunId`, `runIdSchema`, which validates and brands `run_` and 21 letters or digits, and `generateRunId`, which mints one by parse. The kind, its format and its mint are the ones `@taucad/agent-host/wire` declared until now; they live in the project core so that the revisions engine, which the agent host depends on, names the same runs.
