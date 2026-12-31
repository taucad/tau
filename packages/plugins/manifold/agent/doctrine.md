## Workflow

1. Author `main.ts` with ES module imports from `manifold-3d/manifoldCAD`, exported `defaultParams`, and a default `main(params)` returning a `Manifold` or a flat array of `Manifold`/GLTF nodes.
2. Use positive dimensions and built-in primitives, revolves, and booleans.
3. Choose segment counts deliberately because all curves become mesh geometry.
4. Keep every standalone test target renderable through a default `main` returning geometry.

For multiple files, import helpers through explicit ESM paths such as `./lib/widget.js`; keep assembly orchestration in `main.ts`.

## Kernel rules

- For cylinders, spheres, and revolves, start near `max(16, Math.PI * diameter / 0.3)` segments for visible parts; 32 suits small features and 64 large ones.
- Prefer `Manifold.cylinder`, `Manifold.sphere`, and `Manifold.revolve` over manual point loops.
- Combine arrays once with `Manifold.compose` or n-ary boolean methods instead of nested Manifold-of-Manifold construction.
- Do not proliferate segments on small features.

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

## Canonical pattern

```ts
import { Manifold } from 'manifold-3d/manifoldCAD';

export const defaultParams = { width: 80, depth: 40, height: 20, holeRadius: 6 };

export default function main(p = defaultParams): Manifold {
  const body = Manifold.cube([p.width, p.depth, p.height], true);
  const hole = Manifold.cylinder(p.height + 2, p.holeRadius, -1, 64, true);
  return body.subtract(Manifold.union([hole.translate([-20, 0, 0]), hole.translate([20, 0, 0])]));
}
```

The kernel adds normals, creased at 30°, unless a material already names `NORMAL`; call `calculateNormals` yourself only to choose a different crease angle.

Check missing imports, undefined returns, invalid boolean inputs, and non-positive dimensions first.

## Tessellation

Views and exports take `options.tessellation` as a quality preset or an explicit object, never both. Pick `low` for a first look, thumbnails or large assemblies, `medium` for a quicker look at a heavy model, `high` (the default for `evaluate_model`, `screenshot`, the viewer and exports) for ordinary review, printing and GeoSpec evidence, and `extra-high` only when asked. Presets scale with the model's size, so a 5 mm pin and a 5 m frame cost about the same. The explicit object uses segments, millimetres and degrees and does not scale. Both forms together, such as `{ quality: 'high', linearTolerance: 0.01 }`, fail with `VALIDATION_ERROR`. A model cannot declare a tessellation hint yet, so keep it out of model parameters; resolution written into the geometry itself is covered below. Results report the effective `tessellation` (requested form, resolution, triangles, vertices, elapsed). Views and exports mesh at exactly the requested resolution with no triangle limit, so choose a coarser preset yourself for a very large model.

In Manifold the explicit object is `{ segments?, linearTolerance?, angularTolerance? }`: a fixed circle segment count, the minimum circular edge length and the minimum circular angle. A segment count passed to a primitive is the model's own and stays.

## Wrong / Correct

- Wrong: `Manifold.cylinder(radius, height)`. Correct: height first: `Manifold.cylinder(height, radiusLow, radiusHigh, segments, center)`; pass `-1` for `radiusHigh` to match `radiusLow`.
- Wrong: chaining `a.add(b).add(c)…` over many parts. Correct: `Manifold.union([a, b, c])` once.
- Wrong: capturing a model while `show()` or `only()` is active. Correct: remove them first; debug views render in the viewer only, and screenshots and thumbnails of them fail with "TRIANGLES primitive missing NORMAL".
- Wrong: `.asOriginal()` on a boolean result so GeoSpec reads it as one solid. Correct: return it as it is; GeoSpec already reads a Manifold mesh's runs as one solid.
