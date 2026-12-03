---
filesystem: patch
---

A realm whose trust-table records failed now clears its open marks newest first at its next successful record, as recovery of a dead realm already does (STO-25 E1a, P6). Before, clearing them oldest first read the realm's own later marks as writes that overtook an earlier append, so a file holding every acknowledged append was flagged as possibly incomplete.
