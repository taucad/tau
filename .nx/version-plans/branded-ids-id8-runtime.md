---
runtime: patch
---

Give the worker log id and the compute cache collection pass id their own kinds (branded-ids ID8). A `log` or `logBatch` notify whose entry id is not `log_` and 21 letters or digits, the shape every runtime worker mints, is refused as malformed wire. The compute cache's collection pass id is still a UUID; `.tau/cache/compute/v1/gc/state.json` keeps its shape.
