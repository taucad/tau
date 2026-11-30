---
picovoxel: minor
---

`@taucad/picovoxel`: an export after a preview no longer rebuilds every operation: the exact lane takes the grids a fast session already computed with exact provenance, and runs only the operations the fast session's `fastRenorm` default changed. A served grid is materialized only when a call that runs needs it or the kernel reads it, and it is copied as VDB bytes only when the native time it stands for exceeds the copy's estimate; otherwise it is recomputed. Operation keys no longer carry the lane or the artifact, so a serial exact build is served from a multi fast session. Exported bytes are unchanged.
