# @taucad/wgsl

## Responsibility

Raw WGSL field kernel: links, checks and validates a .wgsl model into a GPU field artifact

- Nx project: `wgsl`
- Project root: `packages/plugins/wgsl`
- Placement: `packages/plugins`
- Capabilities: `kernel`
- Host target: `browser`
- Build mode: tsdown ESM build enabled

## Entrypoints

- `src/index.ts`
- `src/webgpu.ts` (`@taucad/wgsl/webgpu`): the WebGPU compiler a renderer serves; imports nothing
- `src/wgsl.plugin.ts`
- `src/wgsl.kernel.ts`: `defineWgslKernel` and `createWgslKernel`, with no naga import
- `src/naga.kernel.ts`: `wgslKernel`, the only module that imports naga-wasm
- `package.json`
- `project.json`

## Commands

Run from the workspace root. These are available project targets; generation does not claim they have passed.

```bash
pnpm nx lint wgsl
pnpm nx test wgsl --watch=false
pnpm nx typecheck wgsl
pnpm nx build wgsl
pnpm nx pkgcheck wgsl
pnpm nx size wgsl
```

## Local maintenance

Read every applicable ancestor before editing this project:

- [root AGENTS](../../../AGENTS.md)
- [packages AGENTS](../../AGENTS.md)
- [packages/plugins AGENTS](../AGENTS.md)

Then follow the [AGENTS policy](../../../docs/policy/agents-md-policy.md), the [project README](./README.md), and these owners:

- [Create Plugin workflow](../../../.agents/skills/create-plugin/SKILL.md)
- [Create Kernel workflow](../../../.agents/skills/create-kernel/SKILL.md)
- [Learning maintenance](../../../.agents/skills/update-agent-memory/SKILL.md)
- [Workspace project policy](../../../docs/policy/workspace-project-policy.md)
- [Runtime architecture policy](../../../docs/policy/runtime-architecture-policy.md)
- [Library API policy](../../../docs/policy/library-api-policy.md)
- [Testing policy](../../../docs/policy/testing-policy.md)

Keep this file limited to verified local entrypoints, invariants and checks. Put cross-project standards in their policy owner and repeatable procedures in a shared skill.

## Project notes

Record durable project-specific facts here after verifying them in current source. Keep task progress in its existing execution record. Route learning candidates through the learning-maintenance owner above, promoting broader rules to their narrowest canonical owner.

- The envelope contract (limits, glue, hashes) is `@taucad/field-core`'s; this package only compiles a source into it. `src/compile.ts` runs the stages in a fixed order (declarations, link, the override check over the files the link read (never an unimported sibling model), textures, lowering, contract check, validator, prefix, envelope, validator with glue) and every refusal is a `SHADER_INVALID` issue at the authored file and line (`RESOURCE_LIMIT` for a breached limit).
- `wgslKernel` validates with naga; `createWgslKernel({ compileShader })` validates with a host's WebGPU compiler (`src/validator.ts`), which Tau Desktop uses because its kernel utility has no WebGPU. Only the first error refuses, mapped through the module's spans as naga's is. Keep naga-wasm out of every module but `src/naga.kernel.ts`, so a desktop bundle never carries it.
- `naga-wasm` loads in `wgslKernel`'s `initialize()` only; nothing at module scope touches it. `src/library/tau-library.ts` is the WESL text of the `tau` library and carries no source spans, so an error inside it is reported at the model line that called it.
- PNG decoding is Tau's own (`src/png.ts`, over `fflate`): no colour management or gamma, so every host gets the same texels. It inflates in 1 KiB slices into exactly `(stride + 1) * height` bytes and refuses any more, and `src/textures.ts` checks the header against `fieldLimits.texelBytes` before inflating, so a decompression bomb costs one slice.
- `src/mesh.ts` (WP-11, lazy in `render` and `export`) meshes via `createWgslMeshSampler`; `src/wgsl.mesh.test.ts` needs Dawn on Vulkan. The WebGL2 fallback (`src/mesh-webgl2.ts`, WP-13) takes naga as an argument and is wired only by `src/naga.kernel.ts`, so `createWgslKernel` reaches neither naga nor `@taucad/field-core/webgl2`; `src/mesh-sampler.test.ts` walks the import graph to pin it.
