---
name: cad-manifold
description: Guides robust Manifold mesh CAD in main.ts. Use when creating or editing TypeScript geometry with manifold-3d/manifoldCAD.
---

# Manifold authoring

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

## Core API

The symbols real Tau models use most, as verbatim declarations. Anything not shown is in the API reference below.

### Classes

```ts
// This library's internal representation of an oriented, 2-manifold, triangle mesh - a simple boundary-representation…
export declare class Manifold
  constructor(mesh: Mesh);
  // Constructs a unit cube (edge lengths all one), by default in the first octant,…
  static cube(size?: Readonly<Vec3>|number, center?: boolean): Manifold;
  // A convenience constructor for the common case of extruding a circle
  static cylinder(
      height: number, radiusLow: number, radiusHigh?: number,
      circularSegments?: number, center?: boolean): Manifold;
  // Constructs a geodesic sphere of a given radius
  static sphere(radius: number, circularSegments?: number): Manifold;
  // Constructs a manifold from a set of polygons/cross-section by extruding them along the Z-axis
  static extrude(
      polygons: CrossSection|Polygons, height: number, nDivisions?: number,
      twistDegrees?: number, scaleTop?: Readonly<Vec2>|number,
      center?: boolean): Manifold;
  // Constructs a manifold from a set of polygons/cross-section by revolving them around the Y-axis…
  static revolve(
      polygons: CrossSection|Polygons, circularSegments?: number,
      revolveDegrees?: number): Manifold;
  // Move this Manifold in space
  translate(v: Readonly<Vec3>): Manifold;
  translate(x: number, y?: number, z?: number): Manifold;
  // Applies an Euler or Tait-Bryan angle rotation to the manifold
  rotate(v: Readonly<Vec3>): Manifold;
  rotate(x: number, y?: number, z?: number): Manifold;
  // Scale this Manifold in space
  scale(v: Readonly<Vec3>|number): Manifold;
  // Fills in vertex properties for normal vectors, calculated from the mesh geometry
  calculateNormals(normalIdx: number, minSharpAngle?: number): Manifold;
  // Boolean union
  add(other: Manifold): Manifold;
  // Boolean difference
  subtract(other: Manifold): Manifold;
  // Boolean intersection
  intersect(other: Manifold): Manifold;
  // Boolean union of the manifolds a and b Boolean union of a list of…
  static union(a: Manifold, b: Manifold): Manifold;
  static union(manifolds: readonly Manifold[]): Manifold;
  // Boolean difference of the manifold b from the manifold a Boolean difference of the…
  static difference(a: Manifold, b: Manifold): Manifold;
  static difference(manifolds: readonly Manifold[]): Manifold;
  // If you copy a manifold, but you want this new copy to have new…
  asOriginal(): Manifold;
  // … 44 more members in the API reference: tetrahedron, ofMesh, smooth, levelSet, transform, mirror, warp, smoothByNormals, smoothOut, refine, refineToLength, refineToTolerance, setProperties, calculateCurvature, intersection, split, splitByPlane, trimByPlane, minkowskiSum, minkowskiDifference, slice, project, hull, compose, decompose, isEmpty, numVert, numTri, numEdge, numProp, numPropVert, and 13 more

// A vector in three dimensional space
Vec3: [number, number, number]

Polygons: SimplePolygon|SimplePolygon[]

// A vector in two dimensional space
Vec2: [number, number]

SimplePolygon: Vec2[]

// Two-dimensional cross sections guaranteed to be without self-intersections, or overlaps between polygons (from construction…
export declare class CrossSection
  // Constructs a square with the given XY dimensions
  static square(size?: Readonly<Vec2>|number, center?: boolean): CrossSection;
  // Constructs a circle of a given radius
  static circle(radius: number, circularSegments?: number): CrossSection;
  // … 28 more members in the API reference: constructor, extrude, revolve, transform, translate, rotate, scale, mirror, warp, offset, simplify, add, subtract, intersect, union, difference, intersection, hull, compose, decompose, ofPolygons, toPolygons, area, isEmpty, numVert, numContour, bounds, delete

// Position a manifold model for later export
export declare class GLTFNode extends BaseGLTFNode
  manifold?: Manifold
  material?: GLTFMaterial
  clone(newParent?: BaseGLTFNode): GLTFNode;
  // Does this node have any geometry that needs to be converted on export?
  isEmpty(): boolean;

// Define a material using the glTF metallic-roughness physically-based rendering model
export declare interface GLTFMaterial
  // Every vertex in a glTF Mesh has a set of attributes
  attributes?: GLTFAttribute[]
  // Roughness of the material
  roughness?: number
  // Metallic property of the material
  metallic?: number
  // Base colour of the material
  baseColorFactor?: [number, number, number]
  // Transparency of the material
  alpha?: number
  // Render model as unlit or shadeless, as opposed to physically based rendering
  unlit?: boolean
  // Material name
  name?: string
  // If set, this material is a copy of another material on an in-memory glTF…
  sourceMaterial?: GLTFTransform.Material
  // If set, this material is a copy of another material on an in-memory glTF…
  sourceRunID?: number
  // Treat this material as double sided
  doubleSided?: boolean

GLTFAttribute: 'POSITION' | 'NORMAL' | 'TANGENT' | 'TEXCOORD_0' | 'TEXCOORD_1' | 'COLOR_0' | 'JOINTS_0' | 'WEIGHTS_0' | 'SKIP_1' | 'SKIP_2' | 'SKIP_3' | 'SKIP_4'

// The abstract class from which other classes inherit
export declare abstract class BaseGLTFNode
  name?: string
  translation?: Vec3 | ((t: number) => Vec3)
  // From the reference frame of the model being rotated, rotations are applied in *z-y'-x"*…
  rotation?: Vec3 | ((t: number) => Vec3)
  scale?: Vec3 | ((t: number) => Vec3)
  constructor(parent?: BaseGLTFNode);
  readonly parent: BaseGLTFNode | undefined
  // Does this node have any geometry that needs to be converted on export?
  isEmpty(): boolean;
```

### Functions

```ts
// Return a shallow copy of the input manifold with the given material properties applied
export declare function setMaterial(manifold: Manifold, material: GLTFMaterial): Manifold;
```

## API reference

To read any other signature, find its name in `api-index.md`, which lists all 208 symbols by file with the lines that hold each, and read that range of the named file.

- `api-functions.md` — Functions
- `api-types.md` — Types
- `api-classes.md` — Classes
- `api-classes-2.md` — Classes (2)
- `api-interfaces.md` — Interfaces

Read ranges, not whole files. Never copy a reference into a source file.
