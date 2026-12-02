---
filesystem: patch
---

The Project Index's stat walk keeps up to 16 directory listings in flight as a rolling pool, so a slow directory no longer holds up the rest of its level.
