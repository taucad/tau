# @taucad/occt-core

[![npm](https://img.shields.io/npm/v/@taucad/occt-core)](https://www.npmjs.com/package/@taucad/occt-core)
[![downloads](https://img.shields.io/npm/dm/@taucad/occt-core)](https://www.npmjs.com/package/@taucad/occt-core)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/occt-core)](https://www.npmjs.com/package/@taucad/occt-core)
[![license](https://img.shields.io/npm/l/@taucad/occt-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Shared OpenCascade lifecycle, threading, error, and tracing helpers

## Why @taucad/occt-core?

- **One OCCT lifecycle** — `@taucad/opencascade` and `@taucad/replicad` load, thread, scope, and trace
  the same way instead of each carrying a copy.
- **Threading you can inspect** — `detectMultiThreadSupport()` reports _why_ a pthread build is
  unavailable (no `SharedArrayBuffer`, no COOP/COEP, insecure context), so a host can degrade knowingly.
- **Handles that get freed** — `createOcScope()` tracks OCCT handles and deletes them on exit.
- **Not a plugin** — no capabilities, no backend at module scope; kernels call it from their own
  `initialize()`.

## Install

```bash
npm i @taucad/occt-core @taucad/runtime
```

`@taucad/runtime` is a required peer — one install must hold one runtime.

## Quick start

Call it from a kernel's `initialize()`, never at module scope:

```typescript
import { createOcScope, detectMultiThreadSupport, initOcct } from '@taucad/occt-core';
import type { OcctModuleFactory } from '@taucad/occt-core';

// The caller resolves both — this package never reaches for a WASM build itself.
declare const wasmUrl: string;
declare const singleThreaded: OcctModuleFactory<unknown>;
declare const multiThreaded: OcctModuleFactory<unknown>;

const threading = detectMultiThreadSupport();
const oc = await initOcct(wasmUrl, threading.supported ? multiThreaded : singleThreaded);
const scope = createOcScope();
try {
  // every embind handle goes through `scope.track(...)`
} finally {
  scope.dispose();
}
```

## API

| Export                                     | Kind      | Purpose                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initOcct`                                 | function  | `(wasmUrl, initializer, options?)` — pure: the caller resolves URL and bindings. `InitOcctOptions`, `OcctModuleFactory`, `OcctModuleOptions`                                                                                                                                                                         |
| `detectMultiThreadSupport`                 | function  | `{ supported, reason }` — why a pthread build is or is not usable. `MultiThreadSupport`                                                                                                                                                                                                                              |
| `activateOccParallelism`                   | function  | `(oc, logger)` — enable OCCT global parallelism; returns the thread count                                                                                                                                                                                                                                            |
| `createOcScope`                            | function  | handle scope with deterministic release; `OcScope`, `OcHandle`                                                                                                                                                                                                                                                       |
| `runOcMain`                                | function  | run user code against the module and normalise its result; `OcRunMainResult`                                                                                                                                                                                                                                         |
| `formatOcRuntimeError`                     | function  | readable message from an OCCT exception; `OcErrorContext`                                                                                                                                                                                                                                                            |
| `OcKernelError`                            | class     | the error kernels surface; `OcExceptionInstance`                                                                                                                                                                                                                                                                     |
| `wrapOcForExceptions`, `wrapOcWithTracing` | functions | exception translation and call tracing; `OcTracingConfig`, `OcTracingResult`, `OcTracingSummary`                                                                                                                                                                                                                     |
| `occtTessellationSchema`                   | schema    | a quality preset (`low` to `extra-high`) or explicit `{ linearTolerance?, angularTolerance? }`, never both; `OcctTessellation`                                                                                                                                                                                       |
| `occtQualityRenderOptionSchema`            | schema    | render options with that union, default `high`, as do `occtQualityStlExportSchema` and `occtQualityGltfExportSchema`                                                                                                                                                                                                 |
| `resolveOcctTessellation`                  | function  | a preset to absolute tolerances from the bounding-box diagonal; explicit tolerances pass through whole                                                                                                                                                                                                               |
| `decodeTfn2Part`                           | function  | `(bytes, { name, componentId, selector, meshIds? })`: the native extractor's `TFN2` part buffer (version 3) to `@taucad/brep-table-core`'s `FaceTablePartInput`, with frames normalised, `parameterMaps` and the faces with a fatal failure; refuses an unknown buffer with a `TFN2_` issue. `Tfn2Part`, `Tfn2Issue` |

## Environment

| Host           | Supported | Notes                                                                               |
| -------------- | --------- | ----------------------------------------------------------------------------------- |
| Browser worker | Yes       | pure JavaScript; no WASM of its own, no Node built-ins in the payload               |
| Node.js        | Yes       | `>=24`; SAB is unconditional, so `detectMultiThreadSupport()` needs no headers here |

The OCCT payload belongs to the calling kernel: this package never bundles one.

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

Apache-2.0 — see [LICENSE](./LICENSE).

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/core/occt)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/occt/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
