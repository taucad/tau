---
wgsl: patch
---

`createWgslKernel` no longer reaches naga-wasm or the WebGL2 sampler through its mesher: the WebGL2 fallback is wired only by `wgslKernel`, which already loads naga. A kernel built with `createWgslKernel` meshes on WebGPU where its host has an adapter and otherwise refuses with `GPU_UNAVAILABLE`, so a bundle of it (Tau Desktop's kernel utility) carries no naga.
