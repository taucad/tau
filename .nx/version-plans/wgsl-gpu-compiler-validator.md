---
wgsl: minor
runtime: minor
---

`@taucad/wgsl` adds `createWgslKernel({ compileShader })`, a WGSL kernel that validates each module with a host's WebGPU compiler (`GPUShaderModule.getCompilationInfo`, Tint in Chromium) instead of naga, which it never loads or bundles, and `createWebGpuShaderCompiler(navigator.gpu)` to build one, also on the dependency-free `@taucad/wgsl/webgpu` subpath. The first error refuses the model as `SHADER_INVALID` at the authored file, line and column, alone and with the reference glue, as naga's does; a compiler that cannot run (no WebGPU, no adapter) refuses it with the reason. `wgslKernel` keeps naga. `@taucad/runtime/electron/main`'s fork resolver may return `applicationPorts`, which the broker transfers in the utility's boot frame and names in `applicationPortIndices`; they are closed with the filesystem port when the fork is refused.
