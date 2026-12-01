---
picovoxel: minor
---

`@taucad/picovoxel` keeps one resident PicoVoxel session per artifact, lane and voxel size while compute reuse is on: the operation tier. A facade call whose inputs repeat a previous build's call returns that build's grid, so an edit recomputes only the operations it reached. Each render reports `build.operations` (`reused`, `computed`), and the `picovoxel.run-main` span carries `tier.hits`, `tier.misses`, `tier.missesSeenBefore`, `tier.opaque`, `tier.entries`, `tier.residentBytes` and `tier.evictions`. Output bytes are unchanged.

New kernel options: `computeReuse` (omitted, it follows the runtime's compute reuse; `false` opens no resident session) and `computeReuseBytes` (the resident grid budget, half of `recycleHeapBytes` by default). A model's own `dispose()` of a resident session is a no-op.
