---
filesystem: patch
---

A compare whose project index was evicted while it walked no longer publishes its result over the index opened for the same root after it, and a cold compare whose open was evicted compares the root again instead of answering an empty result (STO-25 W6, ruling 35), so a cut never misses a racy file the index names.
