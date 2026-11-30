---
revisions: patch
---

`RevisionStatusProjection` gains an optional `treeWriteFailed`, present while the selected checkout's last tree write failed, so a reader of the projection sees the failure its readiness reading is derived from.
