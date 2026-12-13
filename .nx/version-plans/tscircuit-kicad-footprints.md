---
tscircuit: minor
---

A `kicad:<Library>/<Footprint>` footprint outside Tau's bundled KiCad pack now places its pads again, as tscircuit's own resolver does: evaluation downloads its `.kicad_mod` once from tscircuit's KiCad library cache (`https://kicad-mod-cache.tscircuit.com`, now part of the kernel's declared `permissions.network`) into the project's asset store, `node_modules/.tau-tscircuit/`, as a `kicad-footprint` record, and the board view downloads its STEP model there too. Requests carry no credentials or referrer, refuse redirects, and are bounded and cancelled like 3D model downloads. The cache is mutable, so the stored bytes pin the footprint: later renders and fresh runtimes read the store and make no request, and a change upstream does not change a stored board. Only `/<Library>/<Footprint>.kicad_mod` and its `.step` are admitted on that host; a name that is not one library and one footprint is never requested.

With `parts: 'local'`, or `tau` under `TAU_ACQUISITION=locked`, a footprint the store does not hold leaves its part unplaced with one warning naming the footprint, and the rest of the board renders; adding the footprint to the store re-renders the board without a source edit. The kernel version is now 1.8.0.
