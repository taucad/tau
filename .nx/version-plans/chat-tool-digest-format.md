---
agent-plugin: patch
host: patch
mcp: patch
---

The chat tools that name a file's revision (a source revision's files and `arrange_workbench`'s layout and record revisions) check a content digest with the shared `sha256:` digest format of the branded ids program (ID4) instead of a local copy. They admit the same digests, and their JSON Schema `pattern` is unchanged (`^sha256:[0-9a-f]{64}$`); a digest they refuse is now refused with "Expected a content digest: sha256: followed by 64 lowercase hex digits."
