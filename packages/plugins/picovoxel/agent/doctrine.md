## Workflow

1. Author `main.ts`: `import type { Pico, Voxels, Mesh } from 'picovoxel'`, helpers from `picovoxel/shapekernel`, `picovoxel/latticelibrary` and `picovoxel/numerics`.
2. Export `defaultParams` with a `voxelSize` and a default `main(pico, params = defaultParams)` returning `Voxels`, `Mesh`, `{ shape, name?, material? }`, a model envelope, or a flat mixed array; `[]` is an empty scene.
3. For moving parts, read `kinematics-reference.md`: return explicitly named bodies and export `mechanism` or `mechanism(params)` with joints and clips. Fix mechanism warnings.
4. Use the `pico` session Tau passes in. Never call `createPico()` or import `picovoxel/multi`, `picovoxel/raw` or `picovoxel/three`.

Across files, use explicit ESM paths such as `./lib/widget.js` and pass `pico` to helpers.

## Kernel rules

- `voxelSize` is the voxel edge h in millimetres. Choose about one third of the thinnest wall or strut. Time scales with 1/h³, memory and triangles with 1/h². A 200 mm gyroid lamp with 1.5 mm walls at 0.5 mm is about 59 M field evaluations and 1–2 M triangles, minutes per evaluation; a 44 mm geode at 0.5 mm is about 323 k triangles, seconds. A GeoSpec `loadModel` of the part sends about 72 bytes per triangle, so above about 930,000 triangles its claims are refused admission and reported not decided; that is a test ceiling, never a reason to coarsen the design.
- Iterate with per-call `parameters`, e.g. `{ "voxelSize": 1.5 }` on `evaluate_model`, `screenshot` or `export_model`; they are never saved. Stay coarse while iterating and export at the author's value. Tau never changes `voxelSize` itself; edit the source value only when the author asks.
- `voxelSize` is the model, not a mesh setting: PicoVoxel views take no `tessellation` presets. Results report `tessellation` with `voxelSize`, `activeVoxels`, `memoryBytes`, triangles, vertices and elapsed. A fast view that sets no `meshAdaptivity` meshes adaptively at 0.25, so flat regions get fewer, larger triangles and `tessellation` reports `adaptivity`; set `meshAdaptivity` (0 for the uniform mesh) to change it. Exports mesh at 0 unless the export sets `meshAdaptivity`, which needs `lane: 'fast'` (STL only). Tau does not simplify a delivered mesh, so while a view is slow, raise `meshAdaptivity` or coarsen `voxelSize` per call. The grid, exports and GeoSpec subjects stay exact.
- Prefer voxel booleans, offsets, ShapeKernel and LatticeLibrary over manual triangles. Output is mesh, not BRep.
- Prefer an `SdfExpression` (`['max', ['abs', 'x'], ['abs', 'y']]`) over a JS `sdf` callback: expressions fill in parallel, callbacks run serially.
- Stylised characters (mascots, chess pieces, toy creatures) are one blended SDF field: read [characters-reference.md](characters-reference.md) for the smooth-union and ellipsoid helpers.
- Free each large intermediate at its last use. Tau pages idle grids out of the heap, so a model that frees nothing usually still builds with byte-identical output, but every dropped grid stays alive until `main()` returns: the garbage collector cannot free one in the middle of a synchronous `main()`. Paged grids still take memory, so a model that keeps enough of them alive can still fail with `PICO_OUT_OF_MEMORY`. Freeing cuts peak memory about threefold and makes it less likely that Tau recycles the runtime after the render; the heap never shrinks, so it cannot rule that out. Call `dispose()`, pass `{ consume: true }` to a boolean or offset whose receiver is finished (`a.union(b, { consume: true })`), or build a stage in `pico.scope(() => …)`, which frees everything the stage created except what it returns.
- The viewer shows a fast preview; exports and GeoSpec checks replay the model exactly, so they can differ by about one voxel. Never request `lane: 'fast'` for manufacturing exports.

Route TypeScript PicoGK requests here; native C# `main.cs` uses desktop `cad-picogk`.

Check a missing default export, a wrong return type and a non-positive `voxelSize` first. `PICO_OUT_OF_MEMORY` means the model cannot be built at this `voxelSize` and bounds: first free intermediates the model leaves alive, then coarsen `voxelSize` only while the thinnest wall still spans about three voxels, or shrink the bounds to the part, and tell the author. A GeoSpec limit is different: keep the model and report the claim as not decided.

## Parameters

```ts
import { count, mm, oneOf } from '@taucad/params';

export const defaultParams = {
  // Outer width
  width: mm(80, [40, 160], { step: 1 }),
  // Wall thickness
  wall: mm(3, [1.2, 6]),
  // Number of holes
  holes: count(4, [0, 8]),
  /* [Look] */
  // Finish
  finish: oneOf('matte', ['matte', 'gloss']),
};

// Shown with the sliders. A line with a comparison is a rule that has to hold.
export const facts = (p = defaultParams) => ({
  'room inside': p.width - 2 * p.wall,
  'holes fit': p.holes * mm(12) <= p.width - 2 * p.wall,
});
```

Give every dimension its unit and range: `mm`, `cm`, `inch`, `deg`, `count`, `share` (0 to 1), `grams` and others. The comment above is the label, `/* [Look] */` starts a group. The helpers return plain numbers in mm, degrees and grams, so the rest of the model stays as it is. Give a fixed length its unit too (`p.rows * mm(42)`), work sizes out from other parameters instead of adding bare millimetres, and declare no parameter that the model does not read. `facts` is optional and only calculates: no geometry in it.

## Part names

Name final parts with `{ shape, name }` after transforms, booleans or clones. Import
`PicovoxelResult` with `import type` only.

```ts
import type { Pico } from 'picovoxel';
import type { PicovoxelResult } from '@taucad/picovoxel';

export default function main(pico: Pico): PicovoxelResult {
  return {
    shape: pico.createVoxels({ shape: 'sphere', radius: 10 }),
    name: 'Housing',
  };
}
```

Names trim; blank/omitted names use ordinal `Shape N`. Duplicate labels and Unicode survive;
STL basenames are safe and unique. Raw parts remain valid. Nested arrays, `children`, invalid
shapes/names fail with the output index. Names create no stable identity or hierarchy.
Mechanism bindings require unique authored names.

## Materials

Attach `material` to final descriptors. Return `{ shapes, images?, textures?, samplers? }`
for maps. Find all six `@taucad/picovoxel` authoring types in `tau-api-index.md`.
Read [materials-reference.md](materials-reference.md) for all 17 maps, 11 extensions,
units, UV0 and exports.
