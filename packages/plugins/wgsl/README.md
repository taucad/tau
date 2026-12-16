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

One preset, `default`, selecting `kernels.default`.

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
