# @taucad/field-core

[![npm](https://img.shields.io/npm/v/@taucad/field-core)](https://www.npmjs.com/package/@taucad/field-core)
[![license](https://img.shields.io/npm/l/@taucad/field-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

The field artifact contract, version 0: a WGSL distance-field library module plus a JSON manifest, carried as one
JSON string under `model/vnd.tau.field+json`. Kernels build it; hosts read, check and draw it.

## Why @taucad/field-core?

- **One contract, every emitter.** Raw WGSL, Omega Core, TypeScript and Python kernels return the same envelope;
  `createFieldRender` computes the uniform layout and the three hashes, so no emitter gets them wrong differently.
- **Checked before anything is drawn.** `parseFieldProgram` refuses a wrong version, an unknown or reserved feature,
  a breached limit, an inconsistent layout or texels that do not match their size, without parsing WGSL or decoding
  a texel.
- **No dependencies.** Synchronous SHA-256 and base64 run in a browser worker, Node and Electron alike.

Published under the peer-contract exception of the workspace project policy (Rule 0): the runtime, the viewer and
the field kernels (`@taucad/wgsl` first) compile against one `FieldProgram` type identity.

## Install

```bash
npm i @taucad/field-core
```

## Quick start

A kernel returns the envelope from `render`:

```typescript
import { createFieldRender, fieldMimeType } from '@taucad/field-core';

const output = createFieldRender({
  code: 'var<private> m_radius: f32;\nfn m_field(p: vec3f) -> f32 { return length(p) - m_radius; }',
  entries: { field: 'm_field' },
  uniforms: [{ name: 'm_radius', type: 'f32', pointer: '/radius', value: 10 }],
  bounds: { min: [-20, -20, -20], max: [20, 20, 20], quality: 'proven' },
  part: { id: 'sphere', name: 'Sphere' },
});
// `output.content` is the artifact content of a view declared with `fieldMimeType`.
```

A host checks it once, then plans each slider sample:

```typescript
import { parseFieldProgram, planFieldPreview, writeFieldUniforms } from '@taucad/field-core';

const program = parseFieldProgram(output.content); // throws FieldProgramError (a TypeError) when refused
const plan = planFieldPreview(program, { '/radius': 12 });
if (plan.lane === 'uniforms') {
  device.queue.writeBuffer(buffer, 0, writeFieldUniforms(program, plan.values)); // no kernel run, no compile
}
```

## API

| Export                                                                                 | Purpose                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `fieldMimeType`, `fieldViewId`, `fieldContractVersion`, `fieldLimits`, `fieldFeatures` | Contract constants                                             |
| `FieldProgram` and its member types                                                    | The envelope (contract v0, section 2)                          |
| `createFieldRender`, `createFieldProgram`                                              | Build a checked envelope from what a kernel knows              |
| `parseFieldProgram`, `checkFieldProgram`, `FieldProgramError`                          | Structural check of untrusted content                          |
| `planFieldPreview`                                                                     | Uniform preview lane or evaluate lane for a parameter change   |
| `writeFieldUniforms`, `layoutFieldUniforms`                                            | The uniform block's bytes and layout                           |
| `computeFieldModuleHash`, `computeFieldValuesHash`, `computeFieldTextureHash`          | The three identities                                           |
| `decodeFieldTexels`                                                                    | Texels of a checked texture, for upload                        |
| `locateFieldSource`                                                                    | Authored file and line of a module line, for a compile message |
| `createFieldGlue`, `fieldMarchCore`                                                    | Reference raw-WebGPU glue and the host march core              |
| `fieldMarchProfile`                                                                    | Ray-march parameters shared by the viewer and captures         |

The mesher lives on two subpaths. `@taucad/field-core/mesh` is its CPU half: `planFieldGrid` and `extractFieldMesh`, which reads a `FieldSampler`. `@taucad/field-core/gpu` is its GPU half: `createFieldGpuSampler(program, { grid })` runs the module's `field`, `gradient` and `material` entries through the contract glue in compute passes on a WebGPU device (`navigator.gpu`, or in Node the object from Dawn's `webgpu` package passed as `gpu`), with slots, the clock (`time.default` unless `time` is given) and every texture bound in each pass. With no adapter it throws a `FieldGpuError` whose code is `GPU_UNAVAILABLE`.

```ts
import { createFieldGpuSampler } from '@taucad/field-core/gpu';
import { extractFieldMesh, planFieldGrid } from '@taucad/field-core/mesh';

const sampler = await createFieldGpuSampler(program, { grid: planFieldGrid(program.bounds) });
try {
  const mesh = await extractFieldMesh(sampler);
} finally {
  sampler.destroy();
}
```

A browser with WebGL2 and no WebGPU uses `@taucad/field-core/webgl2` instead: `createFieldWebGl2Sampler(program, { grid, naga })` takes the same job and returns the same shape. naga (the initialised `naga-wasm` functions, passed in so this package keeps no runtime dependency) translates the module, the glue and three fragment entries to GLSL ES 3.00; the grid is drawn as tiled z-slices into float render targets, and gradients and materials as point passes. It runs on an `OffscreenCanvas` by default, so in a worker. It needs `EXT_color_buffer_float`; without a WebGL2 context or that extension it throws `FieldGpuError` `GPU_UNAVAILABLE` with `fieldNeedsWebGpuMessage`.

```ts
import * as naga from 'naga-wasm';
import { createFieldWebGl2Sampler } from '@taucad/field-core/webgl2';

await naga.init();
const sampler = await createFieldWebGl2Sampler(program, { grid: planFieldGrid(program.bounds), naga });
```

`@taucad/field-core/testing` holds the fixtures every field renderer is held to. `thinShellEar` is a thin wall whose distance overestimates inside its scoop, so a march that takes the sample past the wall as the hit shades the wrong depth; `thinShellEarField` is the same field in TypeScript for a reference march on the CPU.

```ts
import { createFieldProgram } from '@taucad/field-core';
import { thinShellEar, thinShellEarField } from '@taucad/field-core/testing';

const program = createFieldProgram(thinShellEar);
thinShellEarField([0, 2.3, 0]); // < 0: inside the wall
```

## Environment

| Host           | Supported | Notes                                 |
| -------------- | --------- | ------------------------------------- |
| Browser worker | Yes       | no Node built-ins, no Web Crypto need |
| Node.js        | Yes       | `>=24`                                |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. This package releases in the fixed version
group with `@taucad/runtime`. The envelope's own `version` changes only with its wire shape; see
[version-policy.md](https://github.com/taucad/tau/blob/main/docs/policy/version-policy.md).

## Security and provenance

Every release is published from GitHub Actions with npm trusted publishing and
[provenance](https://docs.npmjs.com/generating-provenance-statements). Verify a downloaded tree:

```bash
npm audit signatures
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).

## Links

- [Source](https://github.com/taucad/tau/tree/main/packages/core/field)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/field/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
