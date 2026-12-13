---
tscircuit: minor
cli: minor
---

The tscircuit board view now downloads each distinct 3D model on tscircuit's model CDN (`https://modelcdn.tscircuit.com`, the kernel's declared `permissions.network`) once into the project's asset store, `node_modules/.tau-tscircuit/`, and renders its real body. Each model is requested from its canonical URL, without `cachebust_origin`, credentials or a referrer, within 15 seconds and 32 MiB, four at a time, and the request stops when the render is cancelled. Later renders and fresh runtimes on the same project read the store and make no request, and models that reach the store after a placeholder render re-render the board without a source edit. A model URL on any other host is never requested.

The `parts` option now defaults to `online`. `parts: 'local'` renders only from the store, with a placeholder and a warning for each model it does not hold; `tau` under `TAU_ACQUISITION=locked` sets it.

Breaking: `parts: 'online'` no longer downloads `kicad:` footprints, or models from hosts other than the model CDN. A `kicad:` name outside Tau's KiCad pack stays unplaced, and such a model renders as a placeholder with the reason `host-not-allowed`.
