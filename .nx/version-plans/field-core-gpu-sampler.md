---
field-core: minor
---

`@taucad/field-core/gpu` is the field mesher's GPU half. `createFieldGpuSampler` runs a field program's `field`, `gradient` and `material` entries through the contract glue in WebGPU compute passes, with the slot block, the clock (`time.default` unless a `time` is named) and every texture bound in each pass, and returns a `FieldSampler` for `extractFieldMesh`: the grid sampled slab by slab, unit gradients at points, and materials at points. The module's `material` entry always gives the colour; the default grey applies only without one. Without WebGPU, an adapter or a device it throws a `FieldGpuError` with code `GPU_UNAVAILABLE`, and `GPU_FAILED` when the device refuses the shader. In Node, pass Dawn's `create([])` from the `webgpu` package as `gpu`; one device is held per entry object.
