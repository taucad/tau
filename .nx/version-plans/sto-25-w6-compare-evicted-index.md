---
filesystem: patch
---

A compare whose project index was evicted while it walked no longer publishes its result over the index opened for the same root after it (STO-25 W6, ruling 35), so a cold compare answers its own index's racy files and a cut never misses one.
