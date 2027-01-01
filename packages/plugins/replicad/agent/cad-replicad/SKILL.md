---
name: cad-replicad
description: Guides Replicad BRep, Tau physical materials, textures, named interfaces and kinematics. Use for Replicad models and appearance or moving-part requests.
---

# Replicad authoring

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

## Core API

The symbols real Tau models use most, as verbatim declarations. Anything not shown is in the API reference below.

### Functions

```ts
// Creates a drawing pen to programatically draw in 2D
declare function draw(initialPoint?: Point2D): DrawingPen;

Point2D: [number, number]

// Creates the `Drawing` of a circle
declare function drawCircle(radius: number): Drawing;

// Creates the `Drawing` of a rectangle with (optional) rounded corners
declare function drawRoundedRectangle(width: number, height: number, r?: number | {
    rx?: number;
    ry?: number;
}): Drawing;

// Creates a cylinder with the given radius and height
export declare function makeCylinder(radius: number, height: number, location?: Point, direction?: Direction): Solid;

Point: SimplePoint | Vector | [number, number] | {
    XYZ: () => gp_XYZ;
    delete: () => void;
}

// A vector-like point or a named principal axis
Direction: Point | AxisName

SimplePoint: [number, number, number]

AxisName: (typeof AXIS_NAMES)[number]

// Creates a box with the given corner points
export declare function makeBox(corner1: Point, corner2: Point): Solid;
```

### Classes

```ts
// DrawingPen is a helper class to draw in 2D
export declare class DrawingPen extends BaseSketcher2d implements GenericSketcher<Drawing>
  constructor(origin?: Point2D);
  // Stop drawing and returns the sketch
  done(): Drawing;
  // Stop drawing, make sure the sketch is closed (by adding a straight line to…
  close(): Drawing;
  // Stop drawing, make sure the sketch is closed (by mirroring the lines between the…
  closeWithMirror(): Drawing;
  // Stop drawing, make sure the sketch is closed (by adding a straight line to…
  closeWithCustomCorner(radius: number, mode?: "fillet" | "chamfer"): Drawing;

// A line drawing to be acted upon
export declare class Sketch implements SketchInterface
  wire: Wire
  constructor(wire: Wire, { defaultOrigin, defaultDirection, }?: {
          defaultOrigin?: Point;
          defaultDirection?: Point;
      });
  // Keeps a copy of `newFace`
  baseFace: Face | null | undefined
  delete(): void;
  clone(): Sketch;
  // Transforms the lines into a face
  face(): Face;
  wires(): Wire;
  faces(): Face;
  // Revolves the drawing on an axis (defined by its direction and an origin (defaults…
  revolve(revolutionAxis?: Point | AxisName, { origin, angle }?: {
          origin?: Point;
          angle?: number;
      }): Shape3D;
  // Extrudes the sketch to a certain distance.(along the default direction and origin of the…
  extrude(extrusionDistance: number, { extrusionDirection, extrusionProfile, twistAngle, origin, }?: {
          extrusionDirection?: Point;
          extrusionProfile?: ExtrusionProfile;
          twistAngle?: number;
          origin?: Point;
      }): Shape3D;
  // Sweep along this sketch another sketch defined in the function `sketchOnPlane`
  sweepSketch(sketchOnPlane: (plane: Plane, origin: Point) => this, sweepConfig?: GenericSweepConfig): Shape3D;
  // Loft between this sketch and another sketch (or an array of them)
  loftWith(otherSketches: this | this[], loftConfig?: LoftConfig, returnShell?: boolean): Shape3D;
  // … 3 more members in the API reference: defaultOrigin, defaultDirection, extrudeUntil

Shape3D: Shell | Solid | CompSolid | Compound

export declare interface ExtrusionProfile
  profile?: "s-curve" | "linear"
  endFactor?: number

export declare interface GenericSweepConfig
  frenet?: boolean
  auxiliarySpine?: Wire | Edge
  law?: null | Law_Function
  transitionMode?: "right" | "transformed" | "round"
  withContact?: boolean
  support?: TopoDS_Shape
  forceProfileSpineOthogonality?: boolean

export declare interface LoftConfig
  ruled?: boolean
  startPoint?: Point
  endPoint?: Point

export declare class Drawing implements DrawingInterface
  constructor(innerShape?: Shape2D);
  clone(): Drawing;
  readonly boundingBox: BoundingBox2d
  rotate(angle: number, center?: Point2D): Drawing;
  translate(xDist: number, yDist: number): Drawing;
  translate(translationVector: Point2D): Drawing;
  scale(scaleFactor: number, center?: Point2D): Drawing;
  // Returns the mirror image of this drawing made with a single point (in center…
  mirror(centerOrDirection: Point2D, origin?: Point2D, mode?: "center" | "plane"): Drawing;
  // Builds a new drawing by cuting another drawing into this one
  cut(other: Drawing): Drawing;
  // Builds a new drawing by merging another drawing into this one
  fuse(other: Drawing): Drawing;
  // Builds a new drawing by intersection this drawing with another
  intersect(other: Drawing): Drawing;
  // Creates a new drawing with some corners filletted, as specified by the radius and…
  fillet(radius: number, filter?: FinderFunction<CornerFinder, Shape2D>): Drawing;
  // Creates a new drawing with some corners filletted, as specified by the radius and…
  chamfer(radius: number, filter?: FinderFunction<CornerFinder, Shape2D>): Drawing;
  // Returns the sketched version of the drawing, on a plane
  sketchOnPlane(inputPlane: Plane): SketchInterface | Sketches;
  sketchOnPlane(inputPlane?: PlaneName, origin?: Point | number): SketchInterface | Sketches;
  // Returns the sketched version of the drawing, on a face
  sketchOnFace(face: Face, scaleMode: ScaleMode): SketchInterface | Sketches;
  // Formats the drawing as a list of SVG paths
  toSVGPaths(): string[] | string[][];
  offset(distance: number, offsetConfig?: Offset2DConfig): Drawing;
  readonly blueprint: Blueprint
  // … 8 more members in the API reference: delete, serialize, stretch, repr, punchHole, toSVG, toSVGViewBox, approximate

Shape2D: Blueprint | Blueprints | CompoundBlueprint | null

FinderFunction: (finder: FinderType, shape: ShapeType) => FinderType

PlaneName: "XY" | "YZ" | "ZX" | "XZ" | "YX" | "ZY" | "front" | "back" | "left" | "right" | "top" | "bottom"

ScaleMode: "original" | "bounds" | "native"

// With an EdgeFinder you can apply a set of filters to find specific edges…
export declare class EdgeFinder extends Finder3d<Edge>
  clone(): EdgeFinder;
  // Filter to find edges that are in a certain direction
  inDirection(direction: Direction): this;
  // Filter to find edges of a certain length
  ofLength(length: number | ((l: number) => boolean)): this;
  // Filter to find edges that are of a cetain curve type
  ofCurveType(curveType: CurveType): this;
  // Filter to find edges that are parallel to a plane
  parallelTo(plane: Plane | StandardPlane | Face): this;
  // Filter to find edges that within a plane
  inPlane(inputPlane: PlaneName | Plane, origin?: Point | number): this;
  // Check if a particular element should be filtered or not according to the current…
  shouldKeep(element: Edge): boolean;
  protected applyFilter(shape: AnyShape): Edge[];

CurveType: "LINE" | "CIRCLE" | "ELLIPSE" | "HYPERBOLA" | "PARABOLA" | "BEZIER_CURVE" | "BSPLINE_CURVE" | "OFFSET_CURVE" | "OTHER_CURVE"

AnyShape: Vertex | Edge | Wire | Face | Shell | Solid | CompSolid | Compound

export declare class _3DShape<Type extends TopoDS_Shape> extends Shape<Type> implements Shape3DLike<Shape3D, ShapeMesh, AnyShape,
  // Builds a new shape out of the two, fused, shapes
  fuse(other: Shape3D, options?: BooleanOperationOptions): Shape3D;
  // Builds a new shape by fusing this shape with all provided shapes in one…
  fuseAll(others: readonly Shape3D[], options?: BooleanOperationOptions): Shape3D;
  // Builds a new shape by removing the tool shape from this shape
  cut(tool: Shape3D, options?: BooleanOperationOptions): Shape3D;
  // Builds a new shape by removing all provided tool shapes in one OCCT boolean…
  cutAll(tools: readonly Shape3D[], options?: BooleanOperationOptions): Shape3D;
  // Builds a new shape by intersecting this shape and another
  intersect(tool: AnyShape, options?: BooleanOperationOptions): Shape3D;
  // Builds a new shape by intersecting this shape with all provided shapes in one…
  intersectAll(tools: readonly AnyShape[], options?: BooleanOperationOptions): Shape3D;
  // Hollows out the current shape, removing the faces found by the `filter` and keeping…
  shell(config: {
          filter: FaceFinder;
          thickness: number;
      }, tolerance?: number): Shape3D;
  shell(thickness: number, finderFcn: FinderFunction<FaceFinder, AnyShape>, tolerance?: number): Shape3D;
  // Creates a new shapes with some edges filletted, as specified in the radius config
  fillet(radiusConfig: RadiusConfig<FilletRadius>, filter?: FinderFunction<EdgeFinder, AnyShape>): Shape3D;
  // Creates a new shapes with some edges chamfered, as specified in the radius config
  chamfer(radiusConfig: RadiusConfig<ChamferRadius>, filter?: FinderFunction<EdgeFinder, AnyShape>): Shape3D;
  // … 3 more members in the API reference: cutPlane, meshShape, draft

export declare interface BooleanOperationOptions
  optimisation?: "none" | "commonFace" | "sameFace"
  // Merge same-domain faces and edges after the Boolean operation
  simplify?: boolean

// A generic way to define radii for fillet or chamfer (the operation)
RadiusConfig: ((e: Edge) => R | null) | R | {
    filter: EdgeFinder;
    radius: R;
    keep?: boolean;
}

FilletRadius: number | [number, number]

// We can defined a chamfer with only a number - in that case it…
ChamferRadius: number | {
    distances: [number, number];
    selectedFace: FinderFunction<FaceFinder, AnyShape>;
} | {
    distance: number;
    angle: number;
    selectedFace: FinderFunction<FaceFinder, AnyShape>;
}

export declare class Shape<Type extends TopoDS_Shape> extends WrappingObj<Type>
  constructor(ocShape: Type);
  clone(): this;
  // Splits the solid parts of this shape with an oriented plane and groups them…
  split(plane?: Plane | PlaneName, offset?: number, tolerance?: number): PlaneSplitResult<Solid | Compound>;
  // Asserts that this shape is a 3D shape (Shell, Solid, CompSolid, or Compound) and…
  asShape3D(): Shape3D;
  // Simplifies the shape by removing unnecessary edges and faces
  simplify(): this;
  // Translates the shape of an arbitrary vector
  translate(xDist: number, yDist: number, zDist: number): this;
  translate(vector: Point): this;
  // Translates the shape on the X axis
  translateX(distance: number): this;
  // Translates the shape on the Y axis
  translateY(distance: number): this;
  // Translates the shape on the Z axis
  translateZ(distance: number): this;
  // Rotates the shape
  rotate(angle: number, position?: Point, direction?: Direction): this;
  // Mirrors the shape through a plane
  mirror(inputPlane?: Plane | PlaneName | Point, origin?: Point): this;
  // Returns a scaled version of the shape
  scale(scale: number, center?: Point): this;
  readonly faces: Face[]
  readonly wires: Wire[]
  readonly boundingBox: BoundingBox
  // … 15 more members in the API reference: serialize, hashCode, isNull, isSame, isEqual, edges, findEdge, findEdges, findFace, findFaces, solids, mesh, meshEdges, blobSTEP, blobSTL

// Pieces grouped by their position relative to an oriented plane
export declare interface PlaneSplitResult<T>
  positive: T | null
  negative: T | null
  on: T | null

export declare class BaseSketcher2d
  firstPoint: Point2D
  constructor(origin?: Point2D);
  movePointerTo(point: Point2D): this;
  lineTo(point: Point2D): this;
  line(xDist: number, yDist: number): this;
  vLine(distance: number): this;
  hLine(distance: number): this;
  vLineTo(yPos: number): this;
  hLineTo(xPos: number): this;
  threePointsArcTo(end: Point2D, midPoint: Point2D): this;
  threePointsArc(xDist: number, yDist: number, viaXDist: number, viaYDist: number): this;
  sagittaArcTo(end: Point2D, sagitta: number): this;
  hSagittaArc(distance: number, sagitta: number): this;
  bulgeArcTo(end: Point2D, bulge: number): this;
  tangentArcTo(end: Point2D): this;
  tangentArc(xDist: number, yDist: number): this;
  ellipse(xDist: number, yDist: number, horizontalRadius: number, verticalRadius: number, rotation?: number, longAxis?: boolean, sweep?: boolean): this;
  halfEllipse(xDist: number, yDist: number, minorRadius: number, sweep?: boolean): this;
  bezierCurveTo(end: Point2D, controlPoints: Point2D | Point2D[]): this;
  quadraticBezierCurveTo(end: Point2D, controlPoint: Point2D): this;
  cubicBezierCurveTo(end: Point2D, startControlPoint: Point2D, endControlPoint: Point2D): this;
  smoothSplineTo(end: Point2D, config?: SplineConfig): this;
  // Changes the corner between the previous and next segments
  customCorner(radius: number | ((first: Curve2D, second: Curve2D) => Curve2D[]), mode?: "fillet" | "chamfer" | "dogbone"): this;
  // … 16 more members in the API reference: pointer, pendingCurves, penPosition, penAngle, saveCurve, polarLineTo, polarLine, tangentLine, sagittaArc, vSagittaArc, bulgeArc, vBulgeArc, hBulgeArc, ellipseTo, halfEllipseTo, smoothSpline

SplineConfig: SplineTangent | {
    endTangent?: SplineTangent;
    startTangent?: StartSplineTangent;
    startFactor?: number;
    endFactor?: number;
}

export declare class Sketches
  sketches: Array<Sketch | CompoundSketch>
  constructor(sketches: Array<Sketch | CompoundSketch>);
  wires(): AnyShape;
  faces(): AnyShape;
  // Extrudes each sketch up to the same limiting face, returning only the extrusions
  extrudeUntil(limitingFace: Face, extrusionConfig?: ExtrudeUntilOptions): Shape3D;
  // Extrudes the sketch to a certain distance.(along the default direction and origin of the…
  extrude(extrusionDistance: number, extrusionConfig?: {
          extrusionDirection?: Point;
          extrusionProfile?: ExtrusionProfile;
          twistAngle?: number;
          origin?: Point;
      }): Shape3D;
  // Revolves the drawing on an axis (defined by its direction and an origin (defaults…
  revolve(revolutionAxis?: Point | AxisName, config?: {
          origin?: Point;
          angle?: number;
      }): Shape3D;

export declare interface ExtrudeUntilOptions
  // Defaults to the sketch's direction
  extrusionDirection?: Point

export declare class BoundingBox extends WrappingObj<Bnd_Box>
  constructor(wrapped?: Bnd_Box);
  static fromBounds(min: Point, max: Point): BoundingBox;
  readonly repr: string
  readonly bounds: [SimplePoint, SimplePoint]
  readonly center: SimplePoint
  readonly width: number
  readonly height: number
  readonly depth: number
  add(other: BoundingBox): void;
  isOut(other: BoundingBox): boolean;

// With a FaceFinder you can apply a set of filters to find specific faces…
export declare class FaceFinder extends Finder3d<Face>
  clone(): FaceFinder;
  // Filter to find faces that are parallel to plane or another face
  parallelTo(plane: Plane | StandardPlane | Face): this;
  // Filter to find faces that are of a cetain surface type
  ofSurfaceType(surfaceType: SurfaceType): this;
  // Filter to find faces that are contained in a plane
  inPlane(inputPlane: PlaneName | Plane, origin?: Point | number): this;
  // Check if a particular element should be filtered or not according to the current…
  shouldKeep(element: Face): boolean;
  protected applyFilter(shape: AnyShape): Face[];
```

### Types

```ts
// A shape with optional display and material metadata for rendering
ShapeConfig: {
  shape: AnyShape
  name?: string
  strokeType?: string
  // Physical density in g/cm³ for STEP mass computation
  density?: number
  interfaces?: InterfaceDeclarations
  // CSS color, converted from sRGB to linear glTF base color
  color?: string
  opacity?: number
  metalness?: number
  roughness?: number
  // Engineering material id, such as `pla`
  material?: string
}

// Map of interface names to annotation declarations
InterfaceDeclarations: Record<string, InterfaceDeclaration>

// Replicad interface annotation declaration accepted by Tau's STEP exporter
InterfaceDeclaration: FaceDeclaration | AxisDeclaration | DatumDeclaration | GroupDeclaration
  kind: 'face'
```

## API reference

To read any other signature, find its name in `api-index.md`, which lists all 874 symbols by file with the lines that hold each, and read that range of the named file.

- `api-functions.md` — Functions
- `api-classes.md` — Classes
- `api-classes-2.md` — Classes (2)
- `api-types.md` — Types
- `api-constants.md` — Constants
- `api-interfaces.md` — Interfaces

Read ranges, not whole files. Never copy a reference into a source file.
