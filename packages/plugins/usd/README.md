# @taucad/usd

[![npm](https://img.shields.io/npm/v/@taucad/usd)](https://www.npmjs.com/package/@taucad/usd)
[![downloads](https://img.shields.io/npm/dm/@taucad/usd)](https://www.npmjs.com/package/@taucad/usd)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/usd)](https://www.npmjs.com/package/@taucad/usd)
[![license](https://img.shields.io/npm/l/@taucad/usd)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

USD assembly kernel for `@taucad/runtime`. A `.usda` file places parts, and a part can be a file of any other kernel of
the host: OpenSCAD, Replicad, build123d, a STEP file, a circuit board.

```usda
#usda 1.0
(
    defaultPrim = "Lamp"
    metersPerUnit = 0.001
    upAxis = "Z"
)

def Xform "Lamp"
{
    def Xform "Base" ( prepend payload = @./base.scad@ ) {}
    def Xform "Arm" ( prepend payload = @./arm.ts@ )
    {
        double tau:part:params:length = 80
        double3 xformOp:translate = (0, 0, 20)
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
}
```

## Why @taucad/usd?

- **Any kernel's file is a part** — name it in a payload or reference as if it were USD. Its parameters are attributes, so a variant, a reference or a stronger layer can set them.
- **Builds only what changed** — each part's mesh is kept in the compute store by itself. Opening an assembly again reads every mesh, editing one part builds that one, and moving a part builds none.
- **Shows what it can** — a part that fails gives its message under its prim path and hides nothing else.

## Install

```bash
npm i @taucad/usd @taucad/runtime
```

`@taucad/runtime` is a required peer — one install must hold one runtime. A capability with an options
schema adds `zod` as a second required peer.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { esbuild } from '@taucad/esbuild';
import { openrscad } from '@taucad/openrscad';
import { replicad } from '@taucad/replicad';
import { usd } from '@taucad/usd';

const runtime = defineRuntime({ plugins: [esbuild(), replicad(), openrscad(), usd()] });
```

List the kernels of the parts beside it. Put `usd()` before `assimp()`, which also reads `.usda`.

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export      | Kind            | Use                                                                           |
| ----------- | --------------- | ----------------------------------------------------------------------------- |
| `usd`       | toolkit factory | package-named authoring factory; presets select capabilities                  |
| `plugin`    | toolkit factory | the same factory under its mechanical name, for loaders that read a fixed key |
| `usdKernel` | kernel factory  | direct `kernels` composition, with options                                    |

One preset, `default`, selecting `kernels.default`.

## What it reads

| USD                                                          | Notes                                                                                          |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Layers, sublayers, references, payloads, inherits, variants  | in USD's order of strength                                                                     |
| Transforms, `metersPerUnit`, `upAxis`, visibility, `active`  | parts are millimetres with Z up                                                                |
| `UsdPreviewSurface` materials and pictures                   | also a built-in `surfaces/materials.usda` with metals, plastics and woods                      |
| Revolute, prismatic and fixed physics joints                 | posed by `tau:joint:position`; `tau:joint:follows` and `tau:joint:ratio` make one lead another |
| `tau:part:params:<name>`, with `is` in its `tau` custom data | a value, or a formula over the values above it                                                 |

`.usdc`, `.usdz`, instancing, time samples and USD's own shapes are not read; each gives a warning. It exports GLB.

## Environment

| Host           | Supported | Notes                            |
| -------------- | --------- | -------------------------------- |
| Browser worker | Yes       | no Node built-ins in the payload |
| Node.js        | Yes       | `>=24`                           |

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
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/usd)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/usd/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
