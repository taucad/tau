---
wgsl: minor
runtime: minor
assimp: minor
field-core: minor
---

`@taucad/wgsl` meshes a field: a build offers a `model` view (GLB) after its `field` view, and `glb` and `gltf` exports, so STL, 3MF and the other mesh formats follow through the GLB transcoders. The GPU samples the field inside its bounds (128 cells along the longest side for the view, 256 for an export) with its own slot values, every texture bound and the clock at `time.default`; the CPU extracts a closed, 2-manifold surface and bakes the module's `material` into `COLOR_0` and `_TAU_ROUGHNESS_METALLIC` per vertex (Tau's default grey only when the module has no material entry). A mesh over the job ceiling is refused with `RESOURCE_LIMIT`; a host with neither WebGPU nor WebGL2 gets `GPU_UNAVAILABLE`, and a device that refuses the job `GPU_FAILED`, both new `@taucad/runtime` issue codes. The mesher samples on WebGPU, or on WebGL2 where WebGPU has no adapter; in Node, install a WebGPU entry (Dawn's `create([])` from the `webgpu` package) before opening a field. `@taucad/wgsl` and `@taucad/runtime` release together in the fixed group, so the `@taucad/runtime` with these codes ships beside the `@taucad/wgsl` that returns them; an older runtime maps them to `UNKNOWN` and keeps the message.

`@taucad/assimp` keeps 3MF vertex colour when the source mesh splits vertices at creases: the 3MF writer merges them by position, and the colour cross-check now merges the PLY's vertices the same way. When the colours still cannot be carried over, the 3MF is delivered uncoloured with a `REPRESENTATION_UNSUPPORTED` warning issue instead of a silent success.

`@taucad/field-core/gpu`'s sources reference `@webgpu/types` themselves, so a workspace package that compiles them from source type-checks without listing the WebGPU types; the built declarations are unchanged.
