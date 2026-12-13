---
runtime: patch
---

`@taucad/runtime`'s machine channel validates an artifact's and a job scope's `projectId` with `projectIdSchema` from `@taucad/project-core/project-id` instead of its own copy of the format, so a parsed value is a `ProjectId`. What it accepts is unchanged.
