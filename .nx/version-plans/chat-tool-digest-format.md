---
agent-plugin: patch
host: patch
mcp: patch
---

The chat tools that name a file's revision (a source revision's files and `arrange_workbench`'s layout and record revisions) check a content digest with the shared `sha256:` digest format of the branded ids program (ID4) instead of a local copy. Their JSON Schema `pattern` is now written `^sha256:[\da-f]{64}$`; it admits the same digests as before.
