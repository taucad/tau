---
runtime: minor
---

The runtime admits field artifacts (`model/vnd.tau.field+json`, field contract v0 from `@taucad/field-core`). A kernel offers a field view by returning `createFieldRender(...)` from `render`; the worker checks the envelope and refuses a broken one with the new issue code `FIELD_PROGRAM_INVALID`. Clients narrow a field artifact with `asKnownArtifact` and read its checked program with `readFieldProgram`, which parses each content string once.
