## Workflow

1. Author `main.ts` with ES module imports from `replicad`, camelCase names, exported `defaultParams`, and a default `main(params)` returning a shape, Tau `ShapeConfig[]`, or a `Model` envelope.
2. Prefer BRep-native construction: holes in the source sketch, revolved wall profiles for round shells, and separate named `ShapeConfig` parts when a fused solid is unnecessary.
3. Use analytical arcs/circles where they fit. For involutes, airfoils, spirals, or cycloids, sample about eight control points and use `drawPointsInterpolation(points)` instead of chained lines.
4. For appearance, materials, textures, STEP interfaces or mass requests, read `tau-authoring-reference.md` and use Tau model types from `@taucad/replicad/model`. Use physical `material` for glTF effects beyond the legacy color/opacity/metalness/roughness fields.
5. If parts move relative to one another, read `kinematics-reference.md`. Return separate named parts, export `mechanism` with joints and an animation for every independent motion, and verify the Motion pane plays them.
6. Verify the entry point and every renderable library file independently. Fix material/resource and mechanism warnings even if geometry renders.

For multiple files, import helpers with explicit ESM paths such as `./lib/widget.js`. Library files export geometry builders; `main.ts` assembles them. A standalone test target must export a default `main` returning geometry.

## Kernel rules

- Prefer `fuseAll`, `cutAll`, and `intersectAll` over long pairwise boolean chains.
- Build one prototype, then `clone()` before transforming repeated parts.
- Use the `draw()` pen (`.threePointsArcTo`, `.bezierCurveTo`, `.smoothSplineTo`), `drawCircle`, or `drawPointsInterpolation` instead of polyline approximations.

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

## Tessellation

Views and exports take `options.tessellation` as a preset or an explicit object, never both. Presets scale with the shape's bounding-box diagonal D: `low` (D/500, 30°) for a first look or a large assembly; `medium` (D/2000, 20°) for a quicker look at a heavy model; `high` (D/8000, 12°), the default for `evaluate_model`, `screenshot`, the viewer and exports; `extra-high` (D/32000, 6°) only when asked. The explicit `{ linearTolerance, angularTolerance }` is absolute, in millimetres and degrees, and does not scale with size; an omitted field keeps the kernel default (0.02 mm and 20° to view, 0.01 mm and 20° to export). Both forms together, such as `{ quality: 'high', linearTolerance: 0.01 }`, fail with `VALIDATION_ERROR`. A model cannot declare a tessellation hint yet, so keep it out of model parameters. Results report the effective `tessellation` (requested form, tolerances, triangles, vertices, elapsed). Views and exports mesh at exactly the requested tolerance with no triangle limit, so choose a coarser preset yourself for a very large model.

## Canonical pattern

```ts
import { drawRoundedRectangle, makeCylinder, type Shape3D } from 'replicad';

export const defaultParams = { width: 80, depth: 30, height: 12, holeRadius: 4 };

export default function main(p = defaultParams): Shape3D {
  const body = drawRoundedRectangle(p.width, p.depth, 4).sketchOnPlane('XY').extrude(p.height);
  const hole = makeCylinder(p.holeRadius, p.height + 2);
  return body.cutAll([hole.translate([-20, 0, 0]), hole.translate([20, 0, 0])]);
}
```

Check invalid dimensions, open/self-intersecting sketches, coincident boolean faces, and accidental polyline curves first. `api-*` files cover upstream `replicad`; `tau-api-*` files cover Tau's returned model, material and annotation types. Grep them before assuming a field or API is unavailable.

## Wrong / Correct

- Wrong: `draw().moveTo([0, 0])`. Correct: `draw([0, 0])`, or `pen.movePointerTo([x, y])` before the first segment.
- Wrong: starting a pen with `.tangentArcTo(…)` ("You need a previous curve"). Correct: draw a `lineTo`/`hLine`/arc first; a tangent arc continues the previous curve.
- Wrong: `makeCylinder(r, h).translate(…)` reused in several places. Correct: build once, then `clone()` each copy before transforming.
