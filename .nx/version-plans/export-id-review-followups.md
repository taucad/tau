---
runtime: patch
host: patch
agent-plugin: patch
---

An evaluation's export offers carry each export's own content (`ExportOffer.content`): its declaration's keys with those of enabled middleware for its extension, so sibling exports of one extension can differ. The viewer's export list gives each export of a shared extension that content, rather than its extension's, and lists a format on a route the evaluation can serve: a kernel that declares STL and GLB but whose build wrote only a GLB still offers STL through its GLB to STL transcoder. The viewer keeps an export ID's options and content between visits, in `export/preferences` as `exportOptions` and `exportContent`, which an older page ignores.
