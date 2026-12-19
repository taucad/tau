# @taucad/solidcraft

[![npm](https://img.shields.io/npm/v/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![downloads](https://img.shields.io/npm/dm/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![size](https://img.shields.io/npm/unpacked-size/@taucad/solidcraft)](https://www.npmjs.com/package/@taucad/solidcraft)
[![license](https://img.shields.io/npm/l/@taucad/solidcraft)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

SolidCraft Code (TSX) authoring library for Tau's beta SolidCraft kernel

Runs [SolidCraft Code](https://github.com/tangency-labs/solidcraft/tree/main/typescript) parts, the TSX authoring
language of the SolidCraft CAD app, inside Tau. This package holds the SolidCraft dialect: element lowering, PBR materials and the `cad-solidcraft`
skill. The kernel itself is served by `@taucad/replicad` (`solidcraftKernel`, preset `withSolidcraft`), so a `.tsx` file
that imports `solidcraft` is built on the same OpenCascade payload as Replicad parts. Each `<part>`
becomes one body with its PBR material, and the parts export as STEP, STL, GLB and glTF.

The beta covers single parts: `box`, `cylinder`, `cone`, `sphere`, `torus`, `extrude` and `revolve` of 2D shapes,
booleans, `translate` and `rotate`, `fillet` and `chamfer` with edge selectors, `hole` (diameter, screw size,
counterbore, countersink) and linear or polar patterns. Assemblies, joints, lofts and native SolidCraft commands fail
with a message naming the element. Geometry comes from OpenCascade, not SolidCraft's own engine, so a part can differ
slightly from the same source built in the SolidCraft app.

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

- **One dialect, one engine** — SolidCraft parts lower to a Replicad module, so they share Replicad's OpenCascade payload and kernel pack.
- **Named PBR materials** — `material="PETG"` resolves to a glTF PBR material in the viewer and the glTF export.
- **No module-scope work** — the lowering runs inside the Replicad kernel's capability context.

## Install

```bash
npm i @taucad/replicad @taucad/runtime
```

`@taucad/replicad` depends on this package. `@taucad/runtime` is a required peer — one install must hold one runtime.

## Quick start

```typescript
import { defineRuntime } from '@taucad/runtime/worker';
import { replicad } from '@taucad/replicad';

const runtime = defineRuntime({ plugins: [replicad({ preset: 'withSolidcraft' })] });
```

Hand the definition to a client — `createNodeClient`, `createRuntimeWorker`, or your own host. See
[`@taucad/runtime`](https://www.npmjs.com/package/@taucad/runtime) for the client lifecycle.

## API

| Export               | Kind    | Use                                                                      |
| -------------------- | ------- | ------------------------------------------------------------------------ |
| `solidcraftDialect`  | dialect | the SolidCraft dialect that `@taucad/replicad`'s `solidcraftKernel` runs |
| `SolidcraftMaterial` | type    | a named or glTF PBR material on a `<part>`                               |
| `SolidcraftShape`    | type    | a lowered shape with its material                                        |
| `SolidcraftModel`    | type    | the lowered model the dialect hands to Replicad                          |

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

Apache-2.0 — see [LICENSE](./LICENSE). Bundled third-party payloads keep their own licenses. The authoring API
(elements, parameters and edge selectors) follows the SolidCraft TypeScript client, MIT OR Apache-2.0, Copyright (c) 2026
SolidCraft contributors; see the repository `NOTICE`.

## Links

- [Documentation](https://tau.new/docs/runtime)
- [Source](https://github.com/taucad/tau/tree/main/packages/plugins/solidcraft)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/plugins/solidcraft/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
