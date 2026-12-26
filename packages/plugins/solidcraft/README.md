# @taucad/solidcraft

[![npm](https://img.shields.io/npm/v/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![downloads](https://img.shields.io/npm/dm/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![license](https://img.shields.io/npm/l/@taucad/solidcraft)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

SolidCraft Code (TSX) kernel plugin for Tau (beta)

Runs [SolidCraft Code](https://github.com/tangency-labs/solidcraft/tree/main/typescript) parts, the TSX authoring
language of the SolidCraft CAD app, inside Tau. A `.tsx` file that imports `solidcraft` is rendered, upstream's own
TypeScript client compiles its element tree to engine commands, and SolidCraft's modelling engine, built to
WebAssembly, runs them. Each `<part>` becomes one body with its PBR material, and the parts export as STEP, STL, OpenUSD (USDZ) and GLB.

The beta covers what upstream's client compiles: `box`, `cylinder`, `cone`, `sphere`, `torus`, `extrude`, `revolve` and
`loft` of 2D shapes, booleans, `translate` and `rotate`, `fillet` and `chamfer` with edge selectors, `hole` (diameter,
screw size, counterbore, countersink), linear and polar patterns, and several parts in an `<assembly>`. `<native>` and
`<op>` run any other command upstream's client allows, such as splines, sweeps, sheet metal, surfaces, components and
joints. Linked designs are not available: they need a saved SolidCraft file.

```tsx
import { defineParams, edges, type ParamValues } from 'solidcraft';

export const params = defineParams({ size: { type: 'number', default: 40, unit: 'mm' } });

export default function Plate({ size }: ParamValues<typeof params>) {
  return (
    <part name='plate' material='Aluminum'>
      <difference>
        <fillet radius={4} edges={edges.vertical()}>
          <box size={[size, size, 6]} center={[true, true, false]} />
        </fillet>
        <hole at={[0, 0, 6]} d={8} />
      </difference>
    </part>
  );
}
```

## Why @taucad/solidcraft?

- **One call composes it** — `solidcraft()` registers this package's capabilities with `defineRuntime`.
- **Role factories** — `solidcraftKernel()` support direct authoring, isolated tests, and whole-role ordering outside plugin expansion.
- **No module-scope work** — backends load in `initialize()` and stay in capability context, one payload per worker.

## Install

```bash
npm i @taucad/solidcraft @taucad/runtime
```

`@taucad/runtime` is a required peer — one install must hold one runtime. A capability with an options
schema adds `zod` as a second required peer.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { solidcraft } from '@taucad/solidcraft';

const runtime = defineRuntime({ plugins: [solidcraft()] });
```

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export             | Kind            | Use                                                                           |
| ------------------ | --------------- | ----------------------------------------------------------------------------- |
| `solidcraft`       | toolkit factory | package-named authoring factory; presets select capabilities                  |
| `plugin`           | toolkit factory | the same factory under its mechanical name, for loaders that read a fixed key |
| `solidcraftKernel` | kernel factory  | direct `kernels` composition, with options                                    |

One preset, `default`, selecting `kernels.default`.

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

Apache-2.0 — see [LICENSE](./LICENSE). The engine and SolidCraft's
TypeScript client come from `@taucad/solidcraft-wasm`, MIT OR Apache-2.0, Copyright (c) 2026 SolidCraft contributors,
whose notices ship in that package. The engine is SolidCraft's full modelling engine.

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/solidcraft)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/solidcraft/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
