---
filesystem: patch
---

When a realm that died is recovered by its owner lock, a full-disk edit it wrote in place is now always flagged as possibly incomplete (STO-25 E1a, P30). Before, it was recorded whole when the file's size and modification time still matched its row, which a kill between the in-place write and its truncate can leave on an engine with one-second timestamps, or after an edit that keeps the file's size.

A write in place that this realm saw complete, and whose record alone failed, is recorded whole when the realm's next successful record clears it.
