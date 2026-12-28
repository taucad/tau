---
cache-core: minor
---

A deferred publication (`ComputePublicationTask`) carries the computed `value` it publishes, so a scheduler that keeps values keeps the one the store acknowledged, also when an action was computed more than once.
