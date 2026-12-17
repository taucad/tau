# @taucad/wgsl

[![npm](https://img.shields.io/npm/v/@taucad/wgsl)](https://www.npmjs.com/package/@taucad/wgsl)
[![downloads](https://img.shields.io/npm/dm/@taucad/wgsl)](https://www.npmjs.com/package/@taucad/wgsl)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/wgsl)](https://www.npmjs.com/package/@taucad/wgsl)
[![license](https://img.shields.io/npm/l/@taucad/wgsl)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Raw WGSL field kernel: links, checks and validates a .wgsl model into a GPU field artifact

## Why @taucad/wgsl?

- **A model is a signed distance function** — write `fn field(p: vec3f) -> f32` in WGSL and Tau draws it on the GPU,
  ray-marched in the viewer, with no mesh in between.
- **Checked before it reaches a GPU** — the kernel links imports, checks the field contract (v0), and validates the
  module with naga alone and inside the reference glue, so an error arrives as a located `SHADER_INVALID` issue at the
  author's file and line.
- **A mesh when a file is needed** — the `model` view and the `glb` and `gltf` exports mesh the field on the GPU
  (dual contouring, closed and 2-manifold) with the module's material in per-vertex colour; STL, 3MF and the other
  mesh formats follow through Tau's GLB transcoders.
- **Parameters, textures and time in comments** — an `override` with a `// @param` line becomes a slider with its
  unit; `// @texture` reads a project PNG or raw texels; `// @time` names the model clock.

## Authoring a model

```wgsl
import tau::sdf::{round_box, cylinder_z};
import tau::op::subtract_sharp;

// Plate width.
// @param min=30 max=90 step=1 unit=mm
override width: f32 = 60.0;

// The box that holds the surface for every allowed parameter value, in millimetres (Z up).
const bounds_min = vec3f(-46.0, -21.0, -9.0);
const bounds_max = vec3f(46.0, 21.0, 9.0);

fn field(p: vec3f) -> f32 {
  return subtract_sharp(round_box(p, vec3f(0.5 * width, 20.0, 8.0), 3.0), cylinder_z(p, 5.0));
}
```

`material(p) -> Material` and `gradient(p) -> vec3f` are optional. Models import sibling files with
`import package::<file>::<name>`, and the `tau` library offers `sdf`, `op`, `material` and `color`. A model may not
declare bindings, entry points, module-scope variables, `discard`, derivatives or `tau_` names; the contract owns them.

## Install

```bash
npm i @taucad/wgsl @taucad/runtime
```

`@taucad/runtime` is a required peer — one install must hold one runtime. A capability with an options
schema adds `zod` as a second required peer.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { wgsl } from '@taucad/wgsl';

const runtime = defineRuntime({ plugins: [wgsl()] });
```

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export                       | Kind            | Use                                                                                     |
| ---------------------------- | --------------- | --------------------------------------------------------------------------------------- |
| `wgsl`                       | toolkit factory | package-named authoring factory; presets select capabilities                            |
| `plugin`                     | toolkit factory | the same factory under its mechanical name, for loaders that read a fixed key           |
| `wgslKernel`                 | kernel factory  | direct `kernels` composition, with options                                              |
| `createWgslKernel`           | kernel builder  | a kernel that validates with a host's WebGPU compiler; naga is never bundled            |
| `createWebGpuShaderCompiler` | function        | also `@taucad/wgsl/webgpu`, which imports nothing else: a compiler over `navigator.gpu` |
| `WgslFieldSamplerOpener`     | type            | `createWgslKernel`'s `openFieldSampler`: a host's per-job field sampler                 |
| `WgslMeshJob`                | type            | one mesher job: `grid`, and optionally `values`, `time` and `signal`                    |
| `WgslMeshSampler`            | type            | an opened job: `{ api: 'webgpu' \| 'webgl2', sampler }`                                 |

One preset, `default`, selecting `kernels.default`.

## Meshed model and exports

| View or export | Grid (cells along the longest side of the box) | Contents                                                |
| -------------- | ---------------------------------------------- | ------------------------------------------------------- |
| `model` view   | 128                                            | GLB, Y-up metres                                        |
| `glb`, `gltf`  | 256                                            | `coordinateSystem` and `unit` options, as other kernels |

Each vertex carries linear `COLOR_0` and `_TAU_ROUGHNESS_METALLIC` from the module's `material` entry, or Tau's
default grey without one; the node's `extras.tauFieldMesh` records the grid, clock value, API and adapter. Over 2.5 million
triangles is refused with `RESOURCE_LIMIT`. The mesher samples on `navigator.gpu`, or, in `wgslKernel` only, on WebGL2
(an `OffscreenCanvas` with float render targets, naga loaded lazily) where WebGPU has no adapter; with neither, the view
and the exports fail with `GPU_UNAVAILABLE`. In Node, install a WebGPU entry first, for example Dawn's:

```typescript
import { create } from 'webgpu';

Object.defineProperty(globalThis.navigator, 'gpu', { value: create([]) });
```

The same field gives the same mesh on one adapter; across adapters only exactly rounded fields promise equal topology.

A kernel built with `createWgslKernel` has no WebGL2 fallback, which would need naga. A host with no WebGPU of its own
gives it a sampler instead.

### A host's own sampler

`createWgslKernel({ compileShader, openFieldSampler })` meshes on whatever GPU the host chooses: another process, a
window, a worker, Dawn or a test double. The kernel calls `openFieldSampler(program, job)` once per mesher job; it
resolves with `{ api, sampler }` once `sampler.values` holds every grid node, the kernel calls `gradients` and
`materials`, and it always calls `destroy` exactly once, after success, failure or cancellation. Given, the opener is
the kernel's only sampling route: it neither asks `navigator.gpu` nor falls back to WebGL2. A host that wants a local GPU
first tries it inside its opener.

```typescript
import { createFieldGpuSampler } from '@taucad/field-core/gpu';
import { createWgslKernel } from '@taucad/wgsl';
import { createWebGpuShaderCompiler } from '@taucad/wgsl/webgpu';
import { create } from 'webgpu';

// Held for the life of the process: Dawn aborts when V8 collects its instance mid-call.
const gpu = create([]);

export const nodeWgslKernel = createWgslKernel({
  compileShader: createWebGpuShaderCompiler(gpu),
  openFieldSampler: async (program, job) => ({
    api: 'webgpu',
    sampler: await createFieldGpuSampler(program, { ...job, gpu }),
  }),
})();
```

| The opener                                                           | The view or export                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| throws `FieldGpuError` `GPU_UNAVAILABLE` (nothing can sample)        | `GPU_UNAVAILABLE`, naming the GPU this host provides and its reason |
| throws `FieldGpuError` `GPU_FAILED` (device lost, pass refused)      | `GPU_FAILED` with its reason                                        |
| throws anything else, or a point pass does                           | `GPU_FAILED` with the error's message                               |
| rejects after `job.signal` aborts (it should reject with its reason) | cancelled with `job.signal.reason`                                  |

Tau Desktop's kernel utility opens each job on a window's GPU: main brokers a direct channel between the utility and
the window, and a dedicated worker in the window samples with `createFieldGpuSampler`.

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

A host with no WebGPU of its own can validate with a window's instead: `createWgslKernel({ compileShader })` takes any
function that answers `GPUCompilationMessage`s, and naga-wasm is then never loaded or bundled. Tau Desktop's kernel utility does
this, reaching Chromium's Tint in a window through the main process. A compiler that cannot run (no WebGPU, no adapter)
refuses the model with its reason as `SHADER_INVALID`.

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. This package releases in the
fixed version group with `@taucad/runtime`, so the peer range always matches a published runtime.
See [version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE). Bundled third-party payloads keep their own licenses.

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/wgsl)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/wgsl/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
