---
core-project: patch
revisions: patch
agent-host: patch
filesystem: patch
host: patch
---

Read stored ids and mint new ones through one set of helpers (branded-ids GI0). No export, wire shape or stored shape changes. A revision record whose optional id field is stored as `null` reads as having none without a warning, as one with no such field does.
