# @taucad/electrical

[![npm](https://img.shields.io/npm/v/@taucad/electrical)](https://www.npmjs.com/package/@taucad/electrical)
[![license](https://img.shields.io/npm/l/@taucad/electrical)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

Kernel-neutral electrical metadata contract: the `TAU_electrical` document (version 1), its admission, validation and canonical serialization.

A board's layers, nets, components, pads, traces, vias, pours and check markers, in board millimetres, with ids shared with the `TAU_cad_topology` components. The same canonical bytes ride in a GLB (`TAU_electrical` root extension, read and written by `@taucad/geometry-core`) and in a PCB SVG (`<metadata data-tau-electrical="application/json">`).

```typescript
import { admitElectrical } from '@taucad/electrical';

const outcome = admitElectrical(text);
if (outcome.status === 'admitted') {
  console.log(outcome.payload.nets.length);
} else {
  console.log(outcome.issues.map(({ code, path }) => `${code} at ${path}`));
}
```

- `admitElectrical(textOrBytes, limits?)`: for readers of untrusted input. Never throws; issues carry a stable code, a JSON path, a message and a recovery.
- `validateTauElectrical(payload, carrier)`: for producers, against the topology component ids, node count and board bindings of the final carrier, all required.
- `serializeElectrical(payload)`: the canonical bytes (sorted keys, compact, ASCII only).
- `electricalSvgAttributes`, `electricalSvgMajorVersion`, `electricalSvgMetadataType`: the SVG carrier's `data-tau-*` attribute names and values.
- `createElectricalHitIndex(payload, options?)`: a point index over one board's pads, traces, vias and pours; `hitTest(point, { side, visibleLayers, tolerance })` answers topmost first for the side seen from, in board millimetres.
- `isDurableElectricalId(id)`: whether an id outlives its evaluation (components, pads, layers, boards, authored nets) or is numbered per evaluation (traces, vias, pours, markers, `net:~` nets).

## Install

```bash
pnpm add @taucad/electrical zod
```

`zod` 4 is a peer dependency.
