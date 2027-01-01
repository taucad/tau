# @taucad/openrscad

[![npm](https://img.shields.io/npm/v/@taucad/openrscad)](https://www.npmjs.com/package/@taucad/openrscad)
[![downloads](https://img.shields.io/npm/dm/@taucad/openrscad)](https://www.npmjs.com/package/@taucad/openrscad)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/openrscad)](https://www.npmjs.com/package/@taucad/openrscad)
[![license](https://img.shields.io/npm/l/@taucad/openrscad)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

OpenRSCAD Rust WebAssembly kernel for OpenSCAD language models

## Why @taucad/openrscad?

- **OpenSCAD language, Rust engine** — `.scad` models, including nested `use`/`include` dependencies.
- **Customizer parameters** — OpenSCAD customizer annotations become the parameter schema a host renders.
- **Deterministic exports** — authored-scene GLB for preview, GLB and object-aware 3MF for download.
- **Readable scene graph** — user module calls become nested named nodes, each closed solid is one `EXT_mesh_manifold` mesh below them, and a `TAU_cad_topology` payload maps every module to the triangles it made; anonymous geometry falls back to hex material names.

- **BOSL2 included** — `include <BOSL2/std.scad>` works in a project that does not hold the library; a project's own copy comes first. `isosurface.scad` and the `snap_pin` modules are left out for their licences.
- **Solids from formulas** — a `.field` file says how far a point is from the surface, in OpenSCAD's own expressions, for gyroids, lattices and shells.

```openscad
bounds = [[-20, -20, -20], [20, 20, 20]]; // where to look, and where the solid is cut off
step = 0.8;                               // below the thinnest wall
function field(p) = norm(p) - 18;         // negative inside
```

## Install

```bash
npm i @taucad/openrscad @taucad/runtime zod
```

`@taucad/runtime` and `zod` are required peers: the runtime parses this package's option schemas, so
one install must hold one runtime and one zod.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { openrscad } from '@taucad/openrscad';

const runtime = defineRuntime({ plugins: [openrscad()] });
```

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export                         | Kind            | Use                                                                                 |
| ------------------------------ | --------------- | ----------------------------------------------------------------------------------- |
| `openrscad`                    | toolkit factory | package-named authoring factory; presets select capabilities                        |
| `plugin`                       | toolkit factory | the same factory under its mechanical name, for loaders that read a fixed key       |
| `openrscadKernel`              | kernel factory  | direct `kernels` composition; reads `scad`                                          |
| `fieldKernel`                  | kernel factory  | formula solids; reads `field`                                                       |
| `createOpenrscadKernel`        | kernel builder  | the same kernel with an injected engine binding, for hosts that supply their own    |
| `openrscadOptionsSchema`       | zod schema      | kernel options: `libraryTracing` (`'off'` when left out, `'summary'`, `'per-call'`) |
| `openrscadRenderSchema`        | zod schema      | preview render options                                                              |
| `openrscadExportSchemas`       | zod schemas     | per-target export options (`glb`, `3mf`)                                            |
| `CreateOpenrscadKernelOptions` | type            | `{ loadBackend?, version? }` — a host recipe's backend choice, never a probe        |

One preset, `default`, selecting `kernels.default` and `kernels.field`.

## Environment

| Host           | Supported | Notes                                                                |
| -------------- | --------- | -------------------------------------------------------------------- |
| Browser worker | Yes       | single-threaded WebAssembly engine; no cross-origin isolation needed |
| Node.js        | Yes       | `>=24`; the N-API addon when a platform package matches, else WASM   |

There is one kernel and one package. `@taulabs/openrscad-engine` chooses its own payload through its
export map: a browser or bundler gets the WebAssembly build, and a Node host gets the N-API addon
when one of the engine's platform packages matches it — same artifacts, no WASM startup cost — or
that same WebAssembly build when none does. The fallback is never silent: the engine exports
`backend` (`'native' | 'wasm'`) and the kernel logs it on initialization.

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
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/openrscad)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/openrscad/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
