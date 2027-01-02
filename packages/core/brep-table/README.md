# @taucad/brep-table-core

[![npm](https://img.shields.io/npm/v/@taucad/brep-table-core)](https://www.npmjs.com/package/@taucad/brep-table-core)
[![license](https://img.shields.io/npm/l/@taucad/brep-table-core)](./LICENSE)
[![provenance](https://img.shields.io/badge/provenance-npm-blue)](https://docs.npmjs.com/generating-provenance-statements)

The kernel-neutral BRep face table, `tau.face-table/1`: a binary container (`TFT1`) holding a JSON header, a word
directory and one block of 32-bit words for each part — faces, surface records, trim loops and curves, derived boxes,
edges — that a GPU presenter can upload unchanged. This package reads, validates and writes it, computes its
structure signature and derived boxes, builds hierarchies over it, and casts rays against it on the CPU.

## Why @taucad/brep-table-core?

- **One reader and one writer.** Kernels hand neutral part input to `writeFaceTable`; hosts read with
  `readFaceTable`. Nothing else lays out the bytes, so a table is the same whichever kernel wrote it.
- **Refused before it is drawn.** The validator applies rules V1 to V15 and reports `TABLE_` issues in a fixed order
  (rule, part, face, loop, curve, word). A committed negative corpus holds one table for each code.
- **A reference to test against.** `intersectRay` is the 64-bit CPU intersector a presenter's GPU programs must agree
  with; it agrees with OpenCascade section queries to within 0.01 mm on the committed fixtures. Where a ray holds a curve
  of a Bézier face, so that the first hit cannot be told, it throws a `RangeError` instead of answering.
- **The parametric artifact too.** `writeParametricArtifact` and `readParametricArtifact` wrap a table in the `TPA0`
  container of `tau.parametric/0` with its slots, word program, outputs and guards, and validate the capability rules,
  outputs and caps on top of the table's rules. The names that `@taucad/scalar-core` bounds rounding by are an optional
  section: an artifact without it is read, and every step of its program goes to the kernel.
- **No kernel, no GPU.** The table holds no kernel type (an import test enforces it); its one dependency is the
  kernel-neutral `@taucad/scalar-core`, whose program and guard validators the artifact reader runs. SHA-256 is built
  in, so it runs synchronously in a browser worker, Node and Electron.

Published under the shared-package exception of the workspace project policy (Rule 0): the kernel plugins that write
tables, the viewer that draws them and the lift core that edits them compile against one table type.

## Install

```bash
npm i @taucad/brep-table-core
```

## Quick start

A host reads and checks a table once, then casts rays or builds hierarchies over it:

```typescript
import { buildInstanceHierarchy, intersectRay, readFaceTable } from '@taucad/brep-table-core';

const read = readFaceTable(bytes, { strict: true }); // strict also recomputes derived boxes
if (!read.ok) {
  throw new Error(read.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'));
}
const table = read.value;
const hit = intersectRay(table, [0, 0, 100], [0, 0, -1]); // { instance, part, face, t, point, u, v } or undefined
const instances = buildInstanceHierarchy(table);
```

A writer normalises each part's frames, then writes:

```typescript
import { normalizeFrames, writeFaceTable } from '@taucad/brep-table-core';

const written = writeFaceTable({ build, parts: parts.map(normalizeFrames), instances, materials, edgeTolerance });
if (written.ok) {
  upload(written.value);
}
```

A producer wraps a written table in a parametric artifact; a host reads it back with every rule applied:

```typescript
import { readParametricArtifact, writeParametricArtifact } from '@taucad/brep-table-core';

if (!written.ok) {
  throw new Error(written.issues[0].message);
}
const artifact = writeParametricArtifact({
  format: 'tau.parametric/0',
  producer,
  capability: 'traced',
  table: written.value,
  slots,
  structural,
  program,
  outputs,
  guards,
  names,
  checked,
});
if (!artifact.ok) {
  throw new Error(artifact.issues[0].message);
}
const read = readParametricArtifact(artifact.value, { strict: true });
// when read.ok, read.value.program, .outputs and .guards are ready for @taucad/scalar-core's planPreview
```

The table may also be given as `readFaceTable` returned it. Its records are checked either way. A producer that holds
bytes `writeFaceTable` just returned in the same process can vouch for them instead, once for the read and once for the
write: `readFaceTable(bytes, { trusted: true })` reads the header and the section directory alone, and
`writeParametricArtifact(input, { trusted: true })` checks what it adds alone. Never use either for a table from a store
or a wire, or one whose words a host edited. `writeParametricArtifactSteps` is
the same writer as a generator, for a thread that must stay responsive.

Each step of a parameter drag writes the plan into the table of the artifact that was read, in `f32`, and says what to upload:

```typescript
import { applyOutputs } from '@taucad/brep-table-core';
import { planPreview } from '@taucad/scalar-core';

if (!read.ok || read.value.capability !== 'traced') {
  throw new Error('no program to preview with');
}
const { value: traced } = read;
const plan = planPreview(traced, { '/width': 42 });
if (plan.lane === 'program') {
  const { ranges, faces, instances } = applyOutputs({ table: traced.table, outputs: traced.outputs, values: plan });
  // ranges: runs of `surfaceBlock` words to upload; faces and instances: what moved, boxes already recomputed
}
```

Any other lane needs the kernel, and `applyOutputs` refuses it: a parameter demoted by a failed check plans `anchors` with the outputs that failed. A step it cannot draw (a value or box that is not finite, a radius or weight that is not positive) throws a `RangeError` and leaves the table as it was.

A guard that a rule forgot would draw a picture that is wrong without a word. A host that shows drags therefore passes the check of the drawn step, which tests the faces a step wrote and refuses it the same way:

```typescript
import { createDrawnCheck } from '@taucad/brep-table-core';

const check = createDrawnCheck(traced.table); // once a table, before the first step
applyOutputs({ table: traced.table, outputs: traced.outputs, values: plan, check });
```

It finds a trim outside its face's parameter box, two trims of a face that cross, a hole outside its outline or in another hole, two loops of a closed face that cross a whole turn apart, and two faces of a part that lie over each other on one plane, cylinder, cone, sphere or torus. It knows outlines, not kernels: it does not see a sound shape that is not the one the kernel would build, solids that pass through each other without two faces that look the same way on one surface, or two surfaces that become one during the drag. Two solids that touch in the base table, and still do, are not refused: where their faces lie on each other they look opposite ways, and no edge of the table leads from the one solid to the other. Two that slide over each other only during the drag are refused, for the words do not say whether the kernel would make one solid of them. Without edges in the table, nothing counts as a contact. A step that writes too many faces and curves to test in about 1 ms is refused too. A producer calls `unsoundSlots` once on the base table and takes the parameters it names off the program. A crossing or a misplaced hole that the base has too is held against no step; any other in the same face is. The rules are proved in `specs/lean/drawn/DrawnTable.lean`. So is that a line or an arc of a hole which shares no point with a loop lies whole on one side of it, so one point of each tells.

Where a parameter has no program, `combineAnchors` estimates the words between the kernel tables a drag was already
given, newest first, and `applyOutputs` writes them into a copy of the newest one. It answers `undefined` where nothing can be
combined: another structure, another order of the faces, a picture that falls apart. Mark what it draws as approximate,
and never commit or export it:

```typescript
import { applyOutputs, combineAnchors, readFaceTable } from '@taucad/brep-table-core';

const words = combineAnchors([
  { value: 40, table: newest },
  { value: 30, table: before },
]);
const outputs = words?.valuesAt(43);
// Into a copy: the answers stay as they are, to be combined again.
const drawn = readFaceTable(Uint8Array.from(newest.bytes));
if (words !== undefined && outputs !== undefined && drawn.ok) {
  const values = { lane: 'program', slots: new Float64Array(0), outputs, moved: [] } as const;
  applyOutputs({ table: drawn.value, outputs: words.outputs, values });
}
```

A host that writes words itself recomputes the derived boxes of the faces it wrote:

```typescript
import { recomputeDerived } from '@taucad/brep-table-core';

recomputeDerived(table, [[part, face]]);
```

How fast the volume, the mass and the balance point change with each parameter comes from the artifact alone, without a kernel:

```typescript
import { massRates } from '@taucad/brep-table-core/rates';

const { mass, parameters } = massRates(read.value, { density: () => 0.00124 }); // g/mm³, by part
for (const parameter of parameters) {
  if (parameter.kind === 'smooth') {
    // rate.volume, rate.mass and rate.centre for one unit; below.to and above.to say how far that program holds
  } else if (parameter.kind === 'corner') {
    // the value stands on an edge: `below` and `above` each have a rate, or `none` with a reason
  } else {
    // no rate: parameter.reason and parameter.detail say why. It is never reported as 0.
  }
}
```

A parameter has rates when its level is `exact` or `pose`, or its reason is `at-base`. In the last case the rate holds at the artifact's own values only, and `below.to` and `above.to` are the value itself: every surface the parameter moves is right there, and nothing says how far. A boundary that does not close to 5e-5 gives none for the whole build. The rates are computed in doubles and the reaches measured at up to 32 positions; neither is a proof. The rules behind them are proved in `@taucad/scalar-core` (`specs/lean/Rates.lean`).

## API

| Export                                                                     | Purpose                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `faceTableFormat`, `faceTableMagic`, `brepTableKind`, `brepTableMediaType` | Format tag, container magic, artifact kind and media type  |
| `faceKind`, `curveType`, `faceFlag`, `faceTableLimits`, `none`             | Record constants and limits                                |
| `readFaceTable`, `readFaceTableBody`, `validateFaceTable`, `readContainer` | Read and validate (V1 to V15)                              |
| `/validated`: `openValidatedFaceTable`                                     | Opens a table another thread validated, without a check    |
| `/rates`: `massRates`                                                      | Rates of volume, mass and balance by parameter             |
| `tableIssueCodes`, `hostTableIssueCodes`, `sortIssues`, `toRead`           | Issue codes and the ordered result type                    |
| `writeFaceTable`, `normalizeFrames`, `identityTransform`, `transformBox`   | Write from neutral part input                              |
| `structureSignature`, `structurePreimage`                                  | Structure signature (`sha256:`) and its exact preimage     |
| `writeParametricArtifact`, `readParametricArtifact`, `artifactIssueCodes`  | The `TPA0` parametric artifact (`TracedArtifact` and kin)  |
| `writeParametricArtifactSteps`                                             | The same writer in small steps                             |
| `applyOutputs`                                                             | One drag step: words, transforms, boxes and what to upload |
| `createDrawnCheck`, `unsoundSlots`                                         | Whether the faces a drag step wrote still have sound trims |
| `combineAnchors`                                                           | An estimate between a drag's kernel answers, or none       |
| `compareOutputs`                                                           | A program's faces against those of a kernel's table, a set |
| `recomputeDerived`                                                         | Face and loop boxes after a host wrote a face              |
| `buildHierarchy`, `buildFaceHierarchy`, `buildInstanceHierarchy`           | Skip-linked bounding-volume hierarchies from derived boxes |
| `intersectRay`, `crossSurface`, `readSurface`, `evaluateSurface`           | CPU reference intersector and surface evaluation           |

## Environment

| Host           | Supported | Notes                                 |
| -------------- | --------- | ------------------------------------- |
| Browser worker | Yes       | no Node built-ins, no Web Crypto need |
| Node.js        | Yes       | `>=24`                                |

## Versioning and stability

Pre-1.0: a minor version may break. Pin `~0.1.0` rather than `^0.1.0`. This package releases in the fixed version
group with `@taucad/runtime`. The table's format tag changes only when an earlier reader would accept new bytes and
read them differently; issue codes are append-only. See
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

- [Source](https://github.com/taucad/tau/tree/main/packages/core/brep-table)
- [Changelog](https://github.com/taucad/tau/blob/main/packages/core/brep-table/CHANGELOG.md)
- [Issues](https://github.com/taucad/tau/issues)
