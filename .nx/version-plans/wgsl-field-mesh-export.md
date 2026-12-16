---
wgsl: minor
runtime: minor
assimp: minor
field-core: minor
---

`@taucad/wgsl` meshes a field: a build offers a `model` view (GLB) after its `field` view, and `glb` and `gltf` exports, so STL, 3MF and the other mesh formats follow through the GLB transcoders. The GPU samples the field inside its bounds (128 cells along the longest side for the view, 256 for an export) with its own slot values, every texture bound and the clock at `time.default`; the CPU extracts a closed, 2-manifold surface and bakes the module's `material` into `COLOR_0` and `_TAU_ROUGHNESS_METALLIC` per vertex (Tau's default grey only when the module has no material entry). A mesh over the job ceiling is refused with `RESOURCE_LIMIT`; a host without WebGPU gets `GPU_UNAVAILABLE`, and a device that refuses the job `GPU_FAILED`, both new `@taucad/runtime` issue codes. The mesher needs `navigator.gpu`; in Node, install one (Dawn's `create([])` from the `webgpu` package) before opening a field.

`@taucad/assimp` keeps 3MF vertex colour when the source mesh splits vertices at creases: the 3MF writer merges them by position, and the colour cross-check now merges the PLY's vertices the same way.

`@taucad/field-core/gpu`'s sources reference `@webgpu/types` themselves, so a workspace package that compiles them from source type-checks without listing the WebGPU types; the built declarations are unchanged.
