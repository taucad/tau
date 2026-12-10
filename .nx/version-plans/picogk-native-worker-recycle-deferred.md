---
picogk: patch
---

The desktop PicoGK worker is no longer recycled right after a build that leaves its working set over the compute budget's target. It is marked instead, keeps serving exports and remeshes from the scene it kept, and is recycled at the start of the next build that runs the model, so that build starts from a fresh worker. An export right after such a build is meshed from the kept scene again instead of running the model. Cached results still survive the recycle: the new worker receives every resident record as a file. The build span carries `recyclePending` on the build that marks the worker and `recycled` on the build that starts on the fresh worker. The worker's own recycle request (the browser's heap threshold) still recycles after delivery. Output bytes are unchanged.
