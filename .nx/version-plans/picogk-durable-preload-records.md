---
picogk: patch
---

A durable compute store now warms a new PicoGK process. Records read back from the SQLite or IndexedDB store carry the store's `requiredContent`, and the preload manifest copied it to the worker, whose strict reader refused the whole manifest, so every build in a second process ran with reuse off. The preload manifest now writes exactly the record fields the worker reads.
