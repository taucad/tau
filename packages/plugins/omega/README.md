# @taucad/omega

[![npm](https://img.shields.io/npm/v/@taucad/omega)](https://www.npmjs.com/package/@taucad/omega)
[![downloads](https://img.shields.io/npm/dm/@taucad/omega)](https://www.npmjs.com/package/@taucad/omega)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/omega)](https://www.npmjs.com/package/@taucad/omega)
[![license](https://img.shields.io/npm/l/@taucad/omega)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Omega Core GSL implicit-field kernel for Tau. Spike-grade: not listed in any host runtime yet.

## Why @taucad/omega?

- **One call composes it** — `omega()` registers this package's capabilities with `defineRuntime`.
- **Role factories** — `omegaKernel()` support direct authoring, isolated tests, and whole-role ordering outside plugin expansion.
- **No module-scope work** — backends load in `initialize()` and stay in capability context, one payload per worker.

## Install

```bash
npm i @taucad/omega @taucad/runtime
```

`@taucad/runtime` is a required peer — one install must hold one runtime. This toolkit's
generated configuration schemas make `zod` a second required peer.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { omega } from '@taucad/omega';

const runtime = defineRuntime({ plugins: [omega()] });
```

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export                                     | Kind                     | Use                                                                                           |
| ------------------------------------------ | ------------------------ | --------------------------------------------------------------------------------------------- |
| `omega`                                    | toolkit factory          | package-named authoring factory; presets select capabilities                                  |
| `plugin`                                   | toolkit factory          | the same factory under its mechanical name, for loaders that read a fixed key                 |
| `omegaKernel`                              | kernel factory           | direct `kernels` composition, with options                                                    |
| `omegaOptionsSchema`, `omegaClosureSchema` | options schemas          | an optional explicit closure and the host's bounds; the files a sealed closure maps to        |
| `omegaNative` (`@taucad/omega/native`)     | native kernel deployment | how a host prepares the closure, carried by every kernel registration; imports no kernel code |

One preset, `default`, selecting `kernels.default`.

## What it does

`.gsl` documents (Omega Core's Geometric Shape Language) become a field artifact: a WGSL module, a uniform block
with one slot per `@range` slider and a bounding box, under `model/vnd.tau.field+json` (field contract v0). The
compiler runs in a native worker, `tau-omega-worker`, that Tau builds from pinned Omega Core source and starts inside
the native sandbox with no network.

| Request                             | Answer                                                 |
| ----------------------------------- | ------------------------------------------------------ |
| `describe`                          | one bounded number per `@range` slider                 |
| `evaluate`, `render` (`field` view) | the envelope; GSL errors as located compilation issues |
| `export` (`glb`)                    | Omega's mesher, only when the worker is the full shape |

Not carried by contract v0 and refused with `REPRESENTATION_UNSUPPORTED`: textures (`textMask`, `image`, mesh
SDFs) and the animation clock. Several returned bodies fold into one part.

## Worker shapes

| Shape     | Built with                                                                | Ships                     | Adds                                                 |
| --------- | ------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------- |
| `compile` | `CGO_ENABLED=0`; cross-compiles to every target; bit-for-bit reproducible | yes, in `tau-plugin.json` | `describe`, `compile`                                |
| `full`    | cgo, Rust, protoc, CMake and a C++ toolchain, on the host it runs on      | no                        | `bounds` (declared, derived or proven boxes), `mesh` |

The worker announces its shape and methods in its ready frame; the kernel reads them and never assumes.

```bash
# Build this host's worker and the test-only probe worker, staged as a seed under out/omega-layer.
pnpm nx run omega:prepare-layer
# All six targets, each built twice from a cold cache; fails when two builds differ.
pnpm nx run omega:prepare-layer-all
```

Both need the Go toolchain `omega-source.pin.json` names, on `PATH` or named by `TAU_OMEGA_GO`. Pins in
`tau-plugin.json` are rewritten by `scripts/prepare-omega-worker.mts --compose`, never by hand.

Nobody uploads a layer by hand. On `main`, `.github/workflows/omega-layer-publish.yml` builds every target twice,
publishes each archive as the immutable GitHub Release `omega-layer-<16 hex>` and on both dependency hosts under
`blobs/sha256/<hex>`, and opens a bot pull request when `main` does not pin the bytes it built.

## Environment

| Host           | Supported | Notes                                                                                                     |
| -------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| Browser worker | No        | `taucad.hostTarget: native`; a WASM build of the compiler exists upstream and is unpackaged               |
| Node.js        | Yes       | `>=24`, macOS or Linux (glibc or musl), x64 or arm64                                                      |
| Windows        | No        | The worker cross-compiles and is staged in `tau-plugin.variants.json`; the native sandbox refuses Windows |

## Third-party notices

The shipped worker links Omega Core (MIT), the Go standard library (BSD-3-Clause), participle (MIT), protobuf-go
(BSD-3-Clause) and yaml.v3 (MIT and Apache-2.0). Every closure carries their licence texts under `bin/licenses/` and
a CycloneDX SBOM at `bin/tau-omega-sbom.cdx.json`; `tau-plugin.cdx.json` lists the same components per archive. The
full shape adds Fidget (MPL-2.0), Manifold, OpenVDB and oneTBB (Apache-2.0) and about 170 Rust crates.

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
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/omega)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/omega/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
