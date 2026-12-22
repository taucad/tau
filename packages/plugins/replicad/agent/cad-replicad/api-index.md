# replicad API index

replicad 1.2.1-taulabs.3 · 874 symbols · extracted by TypeScript 5.9.3.

Every symbol appears here exactly once. The heading above each block names the file with its signature, and each top-level symbol names the lines of that file which hold its declaration and members: read only that range.

## Functions — `api-functions.md`

asDir (function) [lines 5-6]
asPnt (function) [lines 8-9]
bypassOperationCache (function) [lines 11-13] — Runs `fn` as library-internal work
createAssembly (function) [lines 15-16]
deserializeShape (function) [lines 18-19]
downcast (function) [lines 21-22]
elementOrdinals (function) [lines 24-26] — Positions of `elements` in the enumeration of `kind` sub shapes…
exportSTEP (function) [lines 28-32]
getOperationCache (function) [lines 34-36] — The installed operation cache, if any
getSingleFace (function) [lines 38-39]
importSTEP (function) [lines 41-43] — Creates a new shapes from a STEP file (as a…
importSTL (function) [lines 45-48] — Creates a new shapes from a STL file (as a…
importSTLAsMesh (function) [lines 50-53] — Imports an STL file (as a Blob or a File)…
isLibraryObject (function) [lines 55-56]
isPoint (function) [lines 58-59]
isProjectionPlane (function) [lines 61-62]
isShape3D (function) [lines 64-65]
isWire (function) [lines 67-68]
iterTopo (function) [lines 70-72] — Yields each distinct sub shape of `topo` kind once, in…
libraryVersion (function) [lines 74-75]
loadFont (function) [lines 77-80] — Import a font in the text system
lookFromPlane (function) [lines 82-83]
makeDirVector (function) [lines 85-86]
makePlane (function) [lines 88-92]
makePln (function) [lines 94-95]
measureArea (function) [lines 97-99] — Measure the area of a shape
measureDistanceBetween (function) [lines 101-103] — Measure the distance between two shapes
measureLength (function) [lines 105-107] — Measure the length of a shape
measureShapeLinearProperties (function) [lines 109-110]
measureShapeSurfaceProperties (function) [lines 112-113]
measureShapeVolumeProperties (function) [lines 115-116]
measureVolume (function) [lines 118-120] — Measure the volume of a shape
mirror (function) [lines 122-123]
ocScope (function) [lines 125-126]
resolveDirection (function) [lines 128-129]
rotate (function) [lines 131-132]
scale (function) [lines 134-135]
setOperationCache (function) [lines 137-140] — Installs an operation cache, or removes it with `undefined`, and…
translate (function) [lines 142-143]
withOcScope (function) [lines 145-147] — Runs `fn` with a fresh {@link ocScope} and disposes it…
addHolesInFace (function) [lines 149-150]
assembleWire (function) [lines 152-153]
atShapeExtremum (function) [lines 155-156]
axis2d (function) [lines 158-159]
backMost (function) [lines 161-162]
basicFaceExtrusion (function) [lines 164-165]
bottomMost (function) [lines 167-168]
cast (function) [lines 170-171]
combineFinderFilters (function) [lines 173-177]
complexExtrude (function) [lines 179-181]
compoundShapes (function) [lines 183-184]
createNamedPlane (function) [lines 186-187]
cut2D (function) [lines 189-190]
cutBlueprints (function) [lines 192-193]
deserializeDrawing (function) [lines 195-197] — Deserializes a drawing from a string
draw (function) [lines 199-201] — Creates a drawing pen to programatically draw in 2D
drawCircle (function) [lines 203-206] — Creates the `Drawing` of a circle
drawEllipse (function) [lines 208-211] — Creates the `Drawing` of an ellipse
drawFaceOutline (function) [lines 213-215] — Creates the `Drawing` out of a face
drawParametricFunction (function) [lines 217-225] — Creates the `Drawing` of parametric function
drawPointsInterpolation (function) [lines 227-232] — Creates the `Drawing` by interpolating points as a curve
drawPolysides (function) [lines 234-237] — Creates the `Drawing` of an polygon in a defined plane
drawProjection (function) [lines 239-245] — Creates the `Drawing` of a projection of a shape on…
drawRectangle (function) [lines 247-251]
drawRoundedRectangle (function) [lines 253-259] — Creates the `Drawing` of a rectangle with (optional) rounded corners
drawSingleCircle (function) [lines 261-264] — Creates the `Drawing` of a circle as one single curve
drawSingleEllipse (function) [lines 266-269] — Creates the `Drawing` of an ellipse as one single curve
drawText (function) [lines 271-278] — Creates the `Drawing` of a text, in a defined font…
extrudeFaceUntil (function) [lines 280-282] — Builds only the extrusion from explicit geometry and direction
finderClauseLog (function) [lines 284-285]
frontMost (function) [lines 287-288]
fuse2D (function) [lines 290-291]
fuseBlueprints (function) [lines 293-294]
GCWithObject (function) [lines 296-297]
GCWithScope (function) [lines 299-301]
genericSweep (function) [lines 303-305]
getFont (function) [lines 307-308]
getManifold (function) [lines 310-311]
getOC (function) [lines 313-314]
intersect2D (function) [lines 316-317]
intersectBlueprints (function) [lines 319-320]
leftMost (function) [lines 322-323]
localGC (function) [lines 325-327]
loft (function) [lines 329-330]
makeAx1 (function) [lines 332-333]
makeAx2 (function) [lines 335-336]
makeAx3 (function) [lines 338-339]
makeBaseBox (function) [lines 341-347] — Builds a rectangular box of the given lengths
makeBezierCurve (function) [lines 349-350]
makeBox (function) [lines 352-354] — Creates a box with the given corner points
makeBSplineApproximation (function) [lines 356-357]
makeCircle (function) [lines 359-360]
makeCompound (function) [lines 362-363]
makeCylinder (function) [lines 365-367] — Creates a cylinder with the given radius and height
makeDirection (function) [lines 369-370]
makeEllipse (function) [lines 372-373]
makeEllipseArc (function) [lines 375-376]
makeEllipsoid (function) [lines 378-380] — Creates an ellipsoid with the given lengths of the axes,…
makeFace (function) [lines 382-383]
makeHelix (function) [lines 385-386]
makeLine (function) [lines 388-389]
makeNewFaceWithinFace (function) [lines 391-392]
makeNonPlanarFace (function) [lines 394-395]
makeOffset (function) [lines 397-398]
makePlaneFromFace (function) [lines 400-401]
makePolygon (function) [lines 403-404]
makeProjectedEdges (function) [lines 406-410]
makeSolid (function) [lines 412-415] — Welds faces and shells into a single shell and then…
makeSphere (function) [lines 417-419] — Creates a sphere with the given radius, centred on the…
makeTangentArc (function) [lines 421-422]
makeThreePointArc (function) [lines 424-425]
makeVertex (function) [lines 427-428]
organiseBlueprints (function) [lines 430-431]
polysideInnerRadius (function) [lines 433-434]
polysidesBlueprint (function) [lines 436-437]
releaseFinderClauseLog (function) [lines 439-440]
revolution (function) [lines 442-443]
rightMost (function) [lines 445-446]
roundedRectangleBlueprint (function) [lines 448-452]
setManifold (function) [lines 454-455]
setOC (function) [lines 457-458]
shapeType (function) [lines 460-461]
sketchCircle (function) [lines 463-465] — Creates the `Sketch` of a circle in a defined plane
sketchEllipse (function) [lines 467-469] — Creates the `Sketch` of an ellispe in a defined plane
sketchFaceOffset (function) [lines 471-473] — Creates the `Sketch` of an offset of a certain face
sketchHelix (function) [lines 475-477] — Creates the `Sketch` of a helix
sketchParametricFunction (function) [lines 479-486] — Creates the `Sketch` of parametric function in a specified plane
sketchPolysides (function) [lines 488-491] — Creates the `Sketch` of an polygon in a defined plane
sketchRectangle (function) [lines 493-495] — Creates the `Sketch` of a rectangle in a defined plane
sketchRoundedRectangle (function) [lines 497-502] — Creates the `Sketch` of a rounded rectangle in a defined…
sketchText (function) [lines 504-514] — Creates the `Sketches` of a text, in a defined font…
supportExtrude (function) [lines 516-517]
textBlueprints (function) [lines 519-526] — Creates the `Blueprints` of a text, in a defined font…
topMost (function) [lines 528-529]
twistExtrude (function) [lines 531-533]
weldShellsAndFaces (function) [lines 535-539] — Welds faces and shells into a single shell

## Classes — `api-classes.md`

_1DShape (class) [lines 5-34] [13 members]
  _1DShape.repr (property)
  _1DShape.curve (property)
  _1DShape.startPoint (property)
  _1DShape.endPoint (property)
  _1DShape.tangentAt (method)
  _1DShape.pointAt (method)
  _1DShape.isClosed (property)
  _1DShape.isPeriodic (property)
  _1DShape.period (property)
  _1DShape.geomType (property)
  _1DShape.length (property)
  _1DShape.orientation (property)
  _1DShape.flipOrientation (method)
_3DShape (class) [lines 36-96] [12 members]
  _3DShape.fuse (method) — Builds a new shape out of the two, fused, shapes
  _3DShape.fuseAll (method) — Builds a new shape by fusing this shape with all…
  _3DShape.cut (method) — Builds a new shape by removing the tool shape from…
  _3DShape.cutAll (method) — Builds a new shape by removing all provided tool shapes…
  _3DShape.intersect (method) — Builds a new shape by intersecting this shape and another
  _3DShape.intersectAll (method) — Builds a new shape by intersecting this shape with all…
  _3DShape.cutPlane (method) — Cuts this shape with a plane and retains one of…
  _3DShape.meshShape (method)
  _3DShape.shell (method) — Hollows out the current shape, removing the faces found by…
  _3DShape.fillet (method) — Creates a new shapes with some edges filletted, as specified…
  _3DShape.chamfer (method) — Creates a new shapes with some edges chamfered, as specified…
  _3DShape.draft (method) — Applies a draft angle to selected faces of the shape
AssemblyExporter (class) [lines 98-98]
BaseSketcher2d (class) [lines 100-217] [39 members]
  BaseSketcher2d.pointer (property)
  BaseSketcher2d.firstPoint (property)
  BaseSketcher2d.pendingCurves (property)
  BaseSketcher2d.constructor (constructor)
  BaseSketcher2d.penPosition (property) — Returns the current pen position as [x, y] coordinates
  BaseSketcher2d.penAngle (property) — Returns the current pen angle in degrees
  BaseSketcher2d.movePointerTo (method)
  BaseSketcher2d.saveCurve (method)
  BaseSketcher2d.lineTo (method)
  BaseSketcher2d.line (method)
  BaseSketcher2d.vLine (method)
  BaseSketcher2d.hLine (method)
  BaseSketcher2d.vLineTo (method)
  BaseSketcher2d.hLineTo (method)
  BaseSketcher2d.polarLineTo (method)
  BaseSketcher2d.polarLine (method)
  BaseSketcher2d.tangentLine (method)
  BaseSketcher2d.threePointsArcTo (method)
  BaseSketcher2d.threePointsArc (method)
  BaseSketcher2d.sagittaArcTo (method)
  BaseSketcher2d.sagittaArc (method)
  BaseSketcher2d.vSagittaArc (method)
  BaseSketcher2d.hSagittaArc (method)
  BaseSketcher2d.bulgeArcTo (method)
  BaseSketcher2d.bulgeArc (method)
  BaseSketcher2d.vBulgeArc (method)
  BaseSketcher2d.hBulgeArc (method)
  BaseSketcher2d.tangentArcTo (method)
  BaseSketcher2d.tangentArc (method)
  BaseSketcher2d.ellipseTo (method)
  BaseSketcher2d.ellipse (method)
  BaseSketcher2d.halfEllipseTo (method)
  BaseSketcher2d.halfEllipse (method)
  BaseSketcher2d.bezierCurveTo (method)
  BaseSketcher2d.quadraticBezierCurveTo (method)
  BaseSketcher2d.cubicBezierCurveTo (method)
  BaseSketcher2d.smoothSplineTo (method)
  BaseSketcher2d.smoothSpline (method)
  BaseSketcher2d.customCorner (method) — Changes the corner between the previous and next segments
Blueprint (class) [lines 219-306] [26 members] — A Blueprint is an abstract Sketch, a 2D set of…
  Blueprint.curves (property)
  Blueprint.constructor (constructor)
  Blueprint.delete (method)
  Blueprint.clone (method) — A copy with its own curves
  Blueprint.repr (property)
  Blueprint.boundingBox (property)
  Blueprint.orientation (property)
  Blueprint.stretch (method)
  Blueprint.scale (method)
  Blueprint.rotate (method)
  Blueprint.translate (method)
  Blueprint.mirror (method) — Returns the mirror image of this drawing made with a…
  Blueprint.sketchOnPlane (method) — Returns the sketched version of the drawing, on a plane
  Blueprint.sketchOnFace (method) — Returns the sketched version of the drawing, on a face
  Blueprint.subFace (method)
  Blueprint.punchHole (method)
  Blueprint.toSVGPathD (method)
  Blueprint.toSVGPath (method)
  Blueprint.toSVGViewBox (method) — Returns the SVG viewbox that corresponds to this drawing
  Blueprint.toSVGPaths (method) — Formats the drawing as a list of SVG paths
  Blueprint.toSVG (method) — Formats the drawing as an SVG image
  Blueprint.firstPoint (property)
  Blueprint.lastPoint (property)
  Blueprint.isInside (method)
  Blueprint.isClosed (method)
  Blueprint.intersects (method)
Blueprints (class) [lines 308-369] [17 members]
  Blueprints.blueprints (property)
  Blueprints.constructor (constructor)
  Blueprints.repr (property)
  Blueprints.clone (method) — A copy with its own curves
  Blueprints.delete (method)
  Blueprints.boundingBox (property)
  Blueprints.stretch (method)
  Blueprints.rotate (method)
  Blueprints.scale (method)
  Blueprints.translate (method)
  Blueprints.mirror (method) — Returns the mirror image of this drawing made with a…
  Blueprints.sketchOnPlane (method) — Returns the sketched version of the drawing, on a plane
  Blueprints.sketchOnFace (method) — Returns the sketched version of the drawing, on a face
  Blueprints.punchHole (method)
  Blueprints.toSVGViewBox (method) — Returns the SVG viewbox that corresponds to this drawing
  Blueprints.toSVGPaths (method) — Formats the drawing as a list of SVG paths
  Blueprints.toSVG (method) — Formats the drawing as an SVG image
BlueprintSketcher (class) [lines 371-390] [5 members]
  BlueprintSketcher.constructor (constructor)
  BlueprintSketcher.done (method) — Stop drawing and returns the sketch
  BlueprintSketcher.close (method) — Stop drawing, make sure the sketch is closed (by adding…
  BlueprintSketcher.closeWithMirror (method) — Stop drawing, make sure the sketch is closed (by mirroring…
  BlueprintSketcher.closeWithCustomCorner (method) — Stop drawing, make sure the sketch is closed (by adding…
BoundingBox2d (class) [lines 392-417] [10 members]
  BoundingBox2d.constructor (constructor)
  BoundingBox2d.repr (property)
  BoundingBox2d.bounds (property)
  BoundingBox2d.center (property)
  BoundingBox2d.width (property)
  BoundingBox2d.height (property)
  BoundingBox2d.outsidePoint (method)
  BoundingBox2d.add (method)
  BoundingBox2d.isOut (method)
  BoundingBox2d.containsPoint (method)
BoundingBox (class) [lines 419-443] [10 members]
  BoundingBox.constructor (constructor)
  BoundingBox.fromBounds (method)
  BoundingBox.repr (property)
  BoundingBox.bounds (property)
  BoundingBox.center (property)
  BoundingBox.width (property)
  BoundingBox.height (property)
  BoundingBox.depth (property)
  BoundingBox.add (method)
  BoundingBox.isOut (method)
Compound (class) [lines 445-445]
CompoundBlueprint (class) [lines 447-511] [18 members]
  CompoundBlueprint.blueprints (property)
  CompoundBlueprint.constructor (constructor)
  CompoundBlueprint.clone (method) — A copy with its own curves
  CompoundBlueprint.delete (method)
  CompoundBlueprint.boundingBox (property)
  CompoundBlueprint.repr (property)
  CompoundBlueprint.stretch (method)
  CompoundBlueprint.rotate (method)
  CompoundBlueprint.scale (method)
  CompoundBlueprint.translate (method)
  CompoundBlueprint.mirror (method) — Returns the mirror image of this drawing made with a…
  CompoundBlueprint.sketchOnPlane (method) — Returns the sketched version of the drawing, on a plane
  CompoundBlueprint.sketchOnFace (method) — Returns the sketched version of the drawing, on a face
  CompoundBlueprint.punchHole (method)
  CompoundBlueprint.toSVGViewBox (method) — Returns the SVG viewbox that corresponds to this drawing
  CompoundBlueprint.toSVGPaths (method) — Formats the drawing as a list of SVG paths
  CompoundBlueprint.toSVGGroup (method)
  CompoundBlueprint.toSVG (method) — Formats the drawing as an SVG image
CompoundSketch (class) [lines 513-559] [11 members] — A group of sketches that should correspond to a unique…
  CompoundSketch.sketches (property)
  CompoundSketch.constructor (constructor)
  CompoundSketch.delete (method)
  CompoundSketch.outerSketch (property)
  CompoundSketch.innerSketches (property)
  CompoundSketch.wires (property)
  CompoundSketch.face (method) — Transforms the lines into a face
  CompoundSketch.extrudeUntil (method) — Extrudes this sketch up to a limiting face, returning only…
  CompoundSketch.extrude (method) — Extrudes the sketch to a certain distance.(along the default direction…
  CompoundSketch.revolve (method) — Revolves the drawing on an axis (defined by its direction…
  CompoundSketch.loftWith (method) — Loft between this sketch and another sketch (or an array…
CompSolid (class) [lines 561-561]
CornerFinder (class) [lines 563-593] [8 members]
  CornerFinder.clone (method)
  CornerFinder.inList (method) — Filter to find corner that have their point are in…
  CornerFinder.atDistance (method) — Filter to find elements that are at a specified distance…
  CornerFinder.atPoint (method) — Filter to find elements that contain a certain point
  CornerFinder.inBox (method) — Filter to find elements that are within a box
  CornerFinder.ofAngle (method) — Filter to find corner that a certain angle between them…
  CornerFinder.shouldKeep (method) — Check if a particular element should be filtered or not…
  CornerFinder.applyFilter (method)
Curve2D (class) [lines 595-647] [20 members]
  Curve2D.constructor (constructor)
  Curve2D.delete (method)
  Curve2D.boundingBox (property)
  Curve2D.repr (property)
  Curve2D.innerCurve (property)
  Curve2D.serialize (method)
  Curve2D.value (method)
  Curve2D.firstPoint (property)
  Curve2D.lastPoint (property)
  Curve2D.firstParameter (property)
  Curve2D.lastParameter (property)
  Curve2D.adaptor (method)
  Curve2D.geomType (property)
  Curve2D.clone (method)
  Curve2D.reverse (method)
  Curve2D.distanceFrom (method)
  Curve2D.isOnCurve (method)
  Curve2D.parameter (method)
  Curve2D.tangentAt (method)
  Curve2D.splitAt (method)
Curve (class) [lines 649-669] [9 members]
  Curve.repr (property)
  Curve.curveType (property)
  Curve.startPoint (property)
  Curve.endPoint (property)
  Curve.pointAt (method)
  Curve.tangentAt (method)
  Curve.isClosed (property)
  Curve.isPeriodic (property)
  Curve.period (property)
DistanceQuery (class) [lines 671-677] [2 members]
  DistanceQuery.constructor (constructor)
  DistanceQuery.distanceTo (method)
DistanceTool (class) [lines 679-685] [2 members]
  DistanceTool.constructor (constructor)
  DistanceTool.distanceBetween (method)
Drawing (class) [lines 687-778] [25 members]
  Drawing.constructor (constructor)
  Drawing.clone (method)
  Drawing.delete (method) — Deletes the curves the drawing owns
  Drawing.serialize (method)
  Drawing.boundingBox (property)
  Drawing.stretch (method)
  Drawing.repr (property)
  Drawing.rotate (method)
  Drawing.translate (method)
  Drawing.scale (method)
  Drawing.mirror (method) — Returns the mirror image of this drawing made with a…
  Drawing.cut (method) — Builds a new drawing by cuting another drawing into this…
  Drawing.fuse (method) — Builds a new drawing by merging another drawing into this…
  Drawing.intersect (method) — Builds a new drawing by intersection this drawing with another
  Drawing.fillet (method) — Creates a new drawing with some corners filletted, as specified…
  Drawing.chamfer (method) — Creates a new drawing with some corners filletted, as specified…
  Drawing.sketchOnPlane (method) — Returns the sketched version of the drawing, on a plane
  Drawing.sketchOnFace (method) — Returns the sketched version of the drawing, on a face
  Drawing.punchHole (method)
  Drawing.toSVG (method) — Formats the drawing as an SVG image
  Drawing.toSVGViewBox (method) — Returns the SVG viewbox that corresponds to this drawing
  Drawing.toSVGPaths (method) — Formats the drawing as a list of SVG paths
  Drawing.offset (method)
  Drawing.approximate (method)
  Drawing.blueprint (property)
DrawingPen (class) [lines 780-800] [5 members] — DrawingPen is a helper class to draw in 2D
  DrawingPen.constructor (constructor)
  DrawingPen.done (method) — Stop drawing and returns the sketch
  DrawingPen.close (method) — Stop drawing, make sure the sketch is closed (by adding…
  DrawingPen.closeWithMirror (method) — Stop drawing, make sure the sketch is closed (by mirroring…
  DrawingPen.closeWithCustomCorner (method) — Stop drawing, make sure the sketch is closed (by adding…
Edge (class) [lines 802-802]
EdgeFinder (class) [lines 804-837] [8 members] — With an EdgeFinder you can apply a set of filters…
  EdgeFinder.clone (method)
  EdgeFinder.inDirection (method) — Filter to find edges that are in a certain direction
  EdgeFinder.ofLength (method) — Filter to find edges of a certain length
  EdgeFinder.ofCurveType (method) — Filter to find edges that are of a cetain curve…
  EdgeFinder.parallelTo (method) — Filter to find edges that are parallel to a plane
  EdgeFinder.inPlane (method) — Filter to find edges that within a plane
  EdgeFinder.shouldKeep (method) — Check if a particular element should be filtered or not…
  EdgeFinder.applyFilter (method)
Face (class) [lines 839-870] [12 members]
  Face.surface (property)
  Face.orientation (property)
  Face.flipOrientation (method)
  Face.geomType (property)
  Face.UVBounds (property)
  Face.pointOnSurface (method)
  Face.uvCoordinates (method)
  Face.normalAt (method)
  Face.center (property)
  Face.outerWire (method)
  Face.innerWires (method)
  Face.triangulation (method)
FaceFinder (class) [lines 872-897] [6 members] — With a FaceFinder you can apply a set of filters…
  FaceFinder.clone (method)
  FaceFinder.parallelTo (method) — Filter to find faces that are parallel to plane or…
  FaceFinder.ofSurfaceType (method) — Filter to find faces that are of a cetain surface…
  FaceFinder.inPlane (method) — Filter to find faces that are contained in a plane
  FaceFinder.shouldKeep (method) — Check if a particular element should be filtered or not…
  FaceFinder.applyFilter (method)

## Classes (2) — `api-classes-2.md`

FaceSketcher (class) [lines 5-31] [7 members] — The FaceSketcher allows you to sketch on a face that…
  FaceSketcher.face (property)
  FaceSketcher.constructor (constructor)
  FaceSketcher.buildWire (method)
  FaceSketcher.done (method) — Stop drawing and returns the sketch
  FaceSketcher.close (method) — Stop drawing, make sure the sketch is closed (by adding…
  FaceSketcher.closeWithMirror (method) — Stop drawing, make sure the sketch is closed (by mirroring…
  FaceSketcher.closeWithCustomCorner (method) — Stop drawing, make sure the sketch is closed (by adding…
LinearPhysicalProperties (class) [lines 33-35] [1 members]
  LinearPhysicalProperties.length (property)
MeshShape (class) [lines 37-122] [27 members]
  MeshShape.constructor (constructor)
  MeshShape.clone (method)
  MeshShape.fuse (method)
  MeshShape.cut (method)
  MeshShape.intersect (method)
  MeshShape.translate (method)
  MeshShape.translateX (method)
  MeshShape.translateY (method)
  MeshShape.translateZ (method)
  MeshShape.rotate (method)
  MeshShape.scale (method)
  MeshShape.mirror (method)
  MeshShape.simplify (method)
  MeshShape.refine (method)
  MeshShape.refineToLength (method)
  MeshShape.refineToTolerance (method)
  MeshShape.hull (method)
  MeshShape.asOriginal (method)
  MeshShape.mesh (method)
  MeshShape.boundingBox (property)
  MeshShape.volume (method)
  MeshShape.surfaceArea (method)
  MeshShape.numTri (method)
  MeshShape.numVert (method)
  MeshShape.numEdge (method)
  MeshShape.isEmpty (property)
  MeshShape.blobSTL (method) — Exports the mesh shape as an STL file Blob
Plane (class) [lines 124-175] [18 members]
  Plane.oc (property)
  Plane.xDir (property)
  Plane.yDir (property)
  Plane.zDir (property)
  Plane.constructor (constructor)
  Plane.delete (method)
  Plane.clone (method)
  Plane.origin (property) — Takes ownership of `newOrigin`
  Plane.translateTo (method)
  Plane.translate (method)
  Plane.translateX (method)
  Plane.translateY (method)
  Plane.translateZ (method)
  Plane.pivot (method)
  Plane.rotate2DAxes (method)
  Plane.setOrigin2d (method)
  Plane.toLocalCoords (method)
  Plane.toWorldCoords (method)
ProjectionCamera (class) [lines 177-205] [10 members]
  ProjectionCamera.constructor (constructor)
  ProjectionCamera.position (property)
  ProjectionCamera.direction (property)
  ProjectionCamera.xAxis (property)
  ProjectionCamera.yAxis (property)
  ProjectionCamera.autoAxes (method)
  ProjectionCamera.setPosition (method)
  ProjectionCamera.setXAxis (method)
  ProjectionCamera.setYAxis (method)
  ProjectionCamera.lookAt (method)
Shape (class) [lines 207-312] [30 members]
  Shape.constructor (constructor)
  Shape.clone (method)
  Shape.serialize (method)
  Shape.hashCode (property)
  Shape.isNull (property)
  Shape.isSame (method)
  Shape.isEqual (method)
  Shape.split (method) — Splits the solid parts of this shape with an oriented…
  Shape.asShape3D (method) — Asserts that this shape is a 3D shape (Shell, Solid,…
  Shape.simplify (method) — Simplifies the shape by removing unnecessary edges and faces
  Shape.translate (method) — Translates the shape of an arbitrary vector
  Shape.translateX (method) — Translates the shape on the X axis
  Shape.translateY (method) — Translates the shape on the Y axis
  Shape.translateZ (method) — Translates the shape on the Z axis
  Shape.rotate (method) — Rotates the shape
  Shape.mirror (method) — Mirrors the shape through a plane
  Shape.scale (method) — Returns a scaled version of the shape
  Shape.edges (property)
  Shape.faces (property)
  Shape.findEdge (method) — Finds a unique edge using a finder function, which receives…
  Shape.findEdges (method) — Finds all matching edges using a finder function, which receives…
  Shape.findFace (method) — Finds a unique face using a finder function, which receives…
  Shape.findFaces (method) — Finds all matching faces using a finder function, which receives…
  Shape.solids (property)
  Shape.wires (property)
  Shape.boundingBox (property)
  Shape.mesh (method) — Exports the current shape as a set of triangle
  Shape.meshEdges (method) — Exports the current shape as a set of lines
  Shape.blobSTEP (method) — Exports the current shape as a STEP file as a…
  Shape.blobSTL (method) — Exports the current shape as a STL file as a…
Shell (class) [lines 314-314]
Sketch (class) [lines 316-382] [15 members] — A line drawing to be acted upon
  Sketch.wire (property)
  Sketch.constructor (constructor)
  Sketch.baseFace (property) — Keeps a copy of `newFace`
  Sketch.delete (method)
  Sketch.clone (method)
  Sketch.defaultOrigin (property) — Keeps a copy of `newOrigin`
  Sketch.defaultDirection (property) — Keeps a copy of `newDirection`
  Sketch.face (method) — Transforms the lines into a face
  Sketch.wires (method)
  Sketch.faces (method)
  Sketch.revolve (method) — Revolves the drawing on an axis (defined by its direction…
  Sketch.extrudeUntil (method) — Extrudes this sketch up to a limiting face, returning only…
  Sketch.extrude (method) — Extrudes the sketch to a certain distance.(along the default direction…
  Sketch.sweepSketch (method) — Sweep along this sketch another sketch defined in the function…
  Sketch.loftWith (method) — Loft between this sketch and another sketch (or an array…
Sketcher (class) [lines 384-548] [41 members] — The FaceSketcher allows you to sketch on a plane
  Sketcher.plane (property)
  Sketcher.pointer (property)
  Sketcher.firstPoint (property)
  Sketcher.pendingEdges (property)
  Sketcher.constructor (constructor)
  Sketcher.delete (method) — Deletes what the sketcher owns
  Sketcher.movePointerTo (method) — Changes the point to start your drawing from
  Sketcher.lineTo (method) — Draws a line from the current point to the point…
  Sketcher.line (method) — Draws a line at the horizontal distance xDist and the…
  Sketcher.vLine (method) — Draws a vertical line of length distance from the current…
  Sketcher.hLine (method) — Draws an horizontal line of length distance from the current…
  Sketcher.vLineTo (method) — Draws a vertical line to the y coordinate
  Sketcher.hLineTo (method) — Draws an horizontal line to the x coordinate
  Sketcher.polarLine (method) — Draws a line from the current point to the point…
  Sketcher.polarLineTo (method) — Draws a line from the current point to the point…
  Sketcher.tangentLine (method) — Draws a line from the current point as a tangent…
  Sketcher.threePointsArcTo (method) — Draws an arc of circle by defining its end point…
  Sketcher.threePointsArc (method) — Draws an arc of circle by defining its end point…
  Sketcher.tangentArcTo (method) — Draws an arc of circle from the current point as…
  Sketcher.tangentArc (method) — Draws an arc of circle from the current point as…
  Sketcher.sagittaArcTo (method) — Draws an arc of circle by defining its end point…
  Sketcher.sagittaArc (method) — Draws an arc of circle by defining its end point…
  Sketcher.vSagittaArc (method) — Draws a vertical arc of circle by defining its end…
  Sketcher.hSagittaArc (method) — Draws an horizontal arc of circle by defining its end…
  Sketcher.bulgeArcTo (method) — Draws an arc of circle by defining its end point…
  Sketcher.bulgeArc (method) — Draws an arc of circle by defining its end point…
  Sketcher.vBulgeArc (method) — Draws a vertical arc of circle by defining its end…
  Sketcher.hBulgeArc (method) — Draws an horizontal arc of circle by defining its end…
  Sketcher.ellipseTo (method) — Draws an arc of ellipse by defining its end point…
  Sketcher.ellipse (method) — Draws an arc of ellipse by defining its end point…
  Sketcher.halfEllipseTo (method) — Draws an arc as half an ellipse, defined by the…
  Sketcher.halfEllipse (method) — Draws an arc as half an ellipse, defined by the…
  Sketcher.bezierCurveTo (method) — Draws a generic bezier curve to the end point, going…
  Sketcher.quadraticBezierCurveTo (method) — Draws a quadratic bezier curve to the end point, using…
  Sketcher.cubicBezierCurveTo (method) — Draws a cubic bezier curve to the end point, using…
  Sketcher.smoothSplineTo (method) — Draws a cubic bezier curve to the end point, attempting…
  Sketcher.smoothSpline (method) — Draws a cubic bezier curve to the end point, attempting…
  Sketcher.buildWire (method)
  Sketcher.done (method) — Builds the sketch
  Sketcher.close (method) — Stop drawing, make sure the sketch is closed (by adding…
  Sketcher.closeWithMirror (method) — Stop drawing, make sure the sketch is closed (by mirroring…
Sketches (class) [lines 550-582] [7 members]
  Sketches.sketches (property)
  Sketches.constructor (constructor)
  Sketches.wires (method)
  Sketches.faces (method)
  Sketches.extrudeUntil (method) — Extrudes each sketch up to the same limiting face, returning…
  Sketches.extrude (method) — Extrudes the sketch to a certain distance.(along the default direction…
  Sketches.revolve (method) — Revolves the drawing on an axis (defined by its direction…
Solid (class) [lines 584-584]
Surface (class) [lines 586-588] [1 members]
  Surface.surfaceType (property)
SurfacePhysicalProperties (class) [lines 590-592] [1 members]
  SurfacePhysicalProperties.area (property)
Transformation (class) [lines 594-628] [11 members]
  Transformation.constructor (constructor)
  Transformation.clone (method)
  Transformation.translate (method)
  Transformation.rotate (method)
  Transformation.mirror (method)
  Transformation.scale (method)
  Transformation.inverse (method)
  Transformation.inverted (method)
  Transformation.coordSystemChange (method)
  Transformation.transformPoint (method)
  Transformation.transform (method)
Vector (class) [lines 630-700] [23 members] — A 3D vector
  Vector.constructor (constructor)
  Vector.wrapped (property)
  Vector.delete (method)
  Vector.repr (property)
  Vector.x (property)
  Vector.y (property)
  Vector.z (property)
  Vector.Length (property) — As `gp_Vec::Magnitude`
  Vector.toTuple (method)
  Vector.cross (method) — As `gp_Vec::Crossed`
  Vector.dot (method) — As `gp_Vec::Dot`
  Vector.sub (method)
  Vector.add (method)
  Vector.multiply (method)
  Vector.normalized (method) — As `gp_Vec::Normalized`
  Vector.normalize (method) — As `gp_Vec::Normalize`
  Vector.getCenter (method)
  Vector.getAngle (method)
  Vector.projectToPlane (method)
  Vector.equals (method)
  Vector.toPnt (method)
  Vector.toDir (method)
  Vector.rotate (method)
Vertex (class) [lines 702-705] [1 members]
  Vertex.asTuple (method)
VolumePhysicalProperties (class) [lines 707-709] [1 members]
  VolumePhysicalProperties.volume (property)
Wire (class) [lines 711-714] [1 members]
  Wire.offset2D (method)
WrappingObj (class) [lines 716-728] [4 members] — The base of every object that owns an OpenCascade value
  WrappingObj.oc (property)
  WrappingObj.constructor (constructor)
  WrappingObj.wrapped (property)
  WrappingObj.delete (method)

## Types — `api-types.md`

AnyShape (type) [lines 5-5]
AxisName (type) [lines 7-7]
ChamferRadius (type) [lines 9-18] — We can defined a chamfer with only a number -…
Corner (type) [lines 20-30] [3 members]
  Corner.firstCurve (property)
  Corner.secondCurve (property)
  Corner.point (property)
CubeFace (type) [lines 32-32]
CurveType (type) [lines 34-34]
Direction (type) [lines 36-37] — A vector-like point or a named principal axis
FilletRadius (type) [lines 39-39]
FilterFcn (type) [lines 41-48] [2 members]
  FilterFcn.element (property)
  FilterFcn.normal (property)
FinderClause (type) [lines 50-56] — One clause user code called on a finder
FinderFunction (type) [lines 58-58]
ManifoldBox (type) [lines 60-64] [2 members]
  ManifoldBox.min (property)
  ManifoldBox.max (property)
ManifoldInstance (type) [lines 66-66]
ManifoldMesh (type) [lines 68-68]
ManifoldVec3 (type) [lines 70-70]
OperationEffect (type) [lines 72-74] — How an operation treats its receiver
PlaneName (type) [lines 76-76]
PlaneSide (type) [lines 78-78]
Point (type) [lines 80-83]
Point2D (type) [lines 85-85]
ProjectionPlane (type) [lines 87-87]
RadiusConfig (type) [lines 89-95] — A generic way to define radii for fillet or chamfer…
ScaleMode (type) [lines 97-97]
Shape2D (type) [lines 99-99]
Shape3D (type) [lines 101-101]
ShapeConfig (type) [lines 103-131] [7 members]
  ShapeConfig.shape (property)
  ShapeConfig.color (property)
  ShapeConfig.alpha (property)
  ShapeConfig.name (property)
  ShapeConfig.metalness (property) — PBR metalness factor (0 = dielectric, 1 = metal)
  ShapeConfig.roughness (property) — PBR roughness factor — threaded to GLTF only (not STEP
  ShapeConfig.density (property) — Material density in g/cm3, written as the shape's STEP material
SimplePoint (type) [lines 133-133]
SingleFace (type) [lines 135-135]
SplineConfig (type) [lines 137-142]
SupportedUnit (type) [lines 144-144]
SurfaceType (type) [lines 146-146]
TopoEntity (type) [lines 148-148]

## Constants — `api-constants.md`

AXIS_NAMES (constant) [lines 5-5]
DEG2RAD (constant) [lines 7-7]
finderClauses (constant) [lines 9-20] [3 members] — Finder clauses by how their arguments describe them, for a…
  finderClauses.value (property)
  finderClauses.combinator (property)
  finderClauses.predicate (property)
HASH_CODE_MAX (constant) [lines 22-22]
RAD2DEG (constant) [lines 24-24]

## Interfaces — `api-interfaces.md`

BooleanOperationOptions (interface) [lines 5-10] [2 members]
  BooleanOperationOptions.optimisation (property)
  BooleanOperationOptions.simplify (property) — Merge same-domain faces and edges after the Boolean operation
BSplineApproximationConfig (interface) [lines 12-20] [4 members]
  BSplineApproximationConfig.tolerance (property)
  BSplineApproximationConfig.degMax (property)
  BSplineApproximationConfig.degMin (property)
  BSplineApproximationConfig.smoothing (property)
CurveLike (interface) [lines 22-49] [9 members]
  CurveLike.delete (method)
  CurveLike.Value (method)
  CurveLike.IsPeriodic (method)
  CurveLike.Period (method)
  CurveLike.IsClosed (method)
  CurveLike.FirstParameter (method)
  CurveLike.LastParameter (method)
  CurveLike.GetType (method)
  CurveLike.D1 (method)
Deletable (interface) [lines 51-53] [1 members]
  Deletable.delete (property)
DrawingInterface (interface) [lines 55-100] [12 members]
  DrawingInterface.clone (method)
  DrawingInterface.delete (method)
  DrawingInterface.boundingBox (property)
  DrawingInterface.stretch (method)
  DrawingInterface.rotate (method)
  DrawingInterface.translate (method)
  DrawingInterface.mirror (method) — Returns the mirror image of this drawing made with a…
  DrawingInterface.sketchOnPlane (method) — Returns the sketched version of the drawing, on a plane
  DrawingInterface.sketchOnFace (method) — Returns the sketched version of the drawing, on a face
  DrawingInterface.toSVG (method) — Formats the drawing as an SVG image
  DrawingInterface.toSVGViewBox (method) — Returns the SVG viewbox that corresponds to this drawing
  DrawingInterface.toSVGPaths (method) — Formats the drawing as a list of SVG paths
ExtrudeUntilOptions (interface) [lines 102-105] [1 members]
  ExtrudeUntilOptions.extrusionDirection (property) — Defaults to the sketch's direction
ExtrusionProfile (interface) [lines 107-111] [2 members]
  ExtrusionProfile.profile (property)
  ExtrusionProfile.endFactor (property)
FaceTriangulation (interface) [lines 113-119] [3 members]
  FaceTriangulation.vertices (property)
  FaceTriangulation.trianglesIndexes (property)
  FaceTriangulation.verticesNormals (property)
FaceUVBounds (interface) [lines 121-129] [4 members]
  FaceUVBounds.uMin (property)
  FaceUVBounds.uMax (property)
  FaceUVBounds.vMin (property)
  FaceUVBounds.vMax (property)
GenericSketcher (interface) [lines 131-276] [34 members] — Sketchers allow the user to draw a two dimentional shape…
  GenericSketcher.movePointerTo (method) — Changes the point to start your drawing from
  GenericSketcher.lineTo (method) — Draws a line from the current point to the point…
  GenericSketcher.line (method) — Draws a line at the horizontal distance xDist and the…
  GenericSketcher.vLine (method) — Draws a vertical line of length distance from the current…
  GenericSketcher.hLine (method) — Draws an horizontal line of length distance from the current…
  GenericSketcher.vLineTo (method) — Draws a vertical line to the y coordinate
  GenericSketcher.hLineTo (method) — Draws an horizontal line to the x coordinate
  GenericSketcher.polarLineTo (method) — Draws a line from the current point to the point…
  GenericSketcher.polarLine (method) — Draws a line from the current point to the point…
  GenericSketcher.tangentLine (method) — Draws a line from the current point as a tangent…
  GenericSketcher.threePointsArcTo (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.threePointsArc (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.sagittaArcTo (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.sagittaArc (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.vSagittaArc (method) — Draws a vertical arc of circle by defining its end…
  GenericSketcher.hSagittaArc (method) — Draws an horizontal arc of circle by defining its end…
  GenericSketcher.bulgeArcTo (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.bulgeArc (method) — Draws an arc of circle by defining its end point…
  GenericSketcher.vBulgeArc (method) — Draws a vertical arc of circle by defining its end…
  GenericSketcher.hBulgeArc (method) — Draws an horizontal arc of circle by defining its end…
  GenericSketcher.tangentArcTo (method) — Draws an arc of circle from the current point as…
  GenericSketcher.tangentArc (method) — Draws an arc of circle from the current point as…
  GenericSketcher.ellipseTo (method) — Draws an arc of ellipse by defining its end point…
  GenericSketcher.ellipse (method) — Draws an arc of ellipse by defining its end point…
  GenericSketcher.halfEllipseTo (method) — Draws an arc as half an ellipse, defined by the…
  GenericSketcher.halfEllipse (method) — Draws an arc as half an ellipse, defined by the…
  GenericSketcher.bezierCurveTo (method) — Draws a generic bezier curve to the end point, going…
  GenericSketcher.quadraticBezierCurveTo (method) — Draws a quadratic bezier curve to the end point, using…
  GenericSketcher.cubicBezierCurveTo (method) — Draws a cubic bezier curve to the end point, using…
  GenericSketcher.smoothSplineTo (method) — Draws a cubic bezier curve to the end point, attempting…
  GenericSketcher.smoothSpline (method) — Draws a cubic bezier curve to the end point, attempting…
  GenericSketcher.done (method) — Stop drawing and returns the sketch
  GenericSketcher.close (method) — Stop drawing, make sure the sketch is closed (by adding…
  GenericSketcher.closeWithMirror (method) — Stop drawing, make sure the sketch is closed (by mirroring…
GenericSweepConfig (interface) [lines 278-292] [7 members]
  GenericSweepConfig.frenet (property)
  GenericSweepConfig.auxiliarySpine (property)
  GenericSweepConfig.law (property)
  GenericSweepConfig.transitionMode (property)
  GenericSweepConfig.withContact (property)
  GenericSweepConfig.support (property)
  GenericSweepConfig.forceProfileSpineOthogonality (property)
LoftConfig (interface) [lines 294-300] [3 members]
  LoftConfig.ruled (property)
  LoftConfig.startPoint (property)
  LoftConfig.endPoint (property)
MeshOptions (interface) [lines 302-306] [2 members]
  MeshOptions.tolerance (property)
  MeshOptions.angularTolerance (property)
MeshShapeMesh (interface) [lines 308-318] [5 members]
  MeshShapeMesh.vertices (property)
  MeshShapeMesh.triangles (property)
  MeshShapeMesh.normals (property)
  MeshShapeMesh.vertProperties (property)
  MeshShapeMesh.numProp (property)
OcScope (interface) [lines 320-330] [2 members] — A deterministic ownership scope for OpenCascade values (and other objects…
  OcScope.keep (method) — Releases a value from the scope
  OcScope.dispose (method) — Deletes every value the scope still owns
OperationCache (interface) [lines 332-358] [6 members] — A host cache
  OperationCache.operation (method)
  OperationCache.step (method)
  OperationCache.elements (method) — Topological elements that user code took from `owner` (the `edges`,…
  OperationCache.resolve (method) — Optional, for a host that traces parameters
  OperationCache.read (method) — Optional, for a host that traces parameters
  OperationCache.modelled (method) — Optional, for a host that traces parameters
OperationRequest (interface) [lines 360-397] [11 members] — One public operation, described lazily
  OperationRequest.op (property) — `Class.method`, `set:Class.property`, `new Class` for a routed constructor, or the…
  OperationRequest.effect (property)
  OperationRequest.receiver (property) — `this` of a method
  OperationRequest.args (property) — The arguments as passed
  OperationRequest.resolved (property) — The arguments as `compute` runs with them
  OperationRequest.finderArgs (property) — Positions of finder arguments among `args`
  OperationRequest.returnsBuilder (property) — The result is a mutable builder (a pen from `draw()`)
  OperationRequest.deterministicErrors (property) — The operation's errors are a deterministic function of its inputs…
  OperationRequest.freshState (property) — For a builder (pen, sketcher) the cache has not seen
  OperationRequest.compute (method) — Runs the operation
  OperationRequest.consume (method) — Deletes what the operation would have deleted
OperationStep (interface) [lines 399-417] [6 members] — The part of an operation that depends on a callback…
  OperationStep.op (property)
  OperationStep.receiver (property)
  OperationStep.deterministicErrors (property) — See {@link OperationRequest.deterministicErrors}
  OperationStep.values (method) — The inputs known after the callback ran (selected element ordinals…
  OperationStep.compute (method)
  OperationStep.consume (method)
PlaneConfig (interface) [lines 419-423] [2 members]
  PlaneConfig.plane (property)
  PlaneConfig.origin (property)
PlaneFace (interface) [lines 425-431] [2 members]
  PlaneFace.pointOnSurface (method)
  PlaneFace.normalAt (method)
PlaneSplitResult (interface) [lines 433-440] [3 members] — Pieces grouped by their position relative to an oriented plane
  PlaneSplitResult.positive (property)
  PlaneSplitResult.negative (property)
  PlaneSplitResult.on (property)
ResolveSite (interface) [lines 442-449] [2 members] — Where `OperationCache.resolve` is called
  ResolveSite.op (property) — `Class.member`, `set:Class.member`, `new Class`, the exported function name, or `callback:<op>`…
  ResolveSite.index (property) — Argument position
Shape3DLike (interface) [lines 451-487] [12 members]
  Shape3DLike.fuse (method)
  Shape3DLike.cut (method)
  Shape3DLike.intersect (method)
  Shape3DLike.translate (method)
  Shape3DLike.translateX (method)
  Shape3DLike.translateY (method)
  Shape3DLike.translateZ (method)
  Shape3DLike.rotate (method)
  Shape3DLike.scale (method)
  Shape3DLike.mirror (method)
  Shape3DLike.mesh (method)
  Shape3DLike.boundingBox (property)
ShapeEdgeMesh (interface) [lines 489-497] [2 members]
  ShapeEdgeMesh.lines (property)
  ShapeEdgeMesh.edgeGroups (property)
ShapeMesh (interface) [lines 499-511] [4 members]
  ShapeMesh.triangles (property)
  ShapeMesh.vertices (property)
  ShapeMesh.normals (property)
  ShapeMesh.faceGroups (property)
SketchInterface (interface) [lines 513-543] [5 members]
  SketchInterface.face (method) — Transforms the lines into a face
  SketchInterface.revolve (method) — Revolves the drawing on an axis (defined by its direction…
  SketchInterface.extrudeUntil (method) — Extrudes the sketch up to a limiting face, returning only…
  SketchInterface.extrude (method) — Extrudes the sketch to a certain distance.(along the default direction…
  SketchInterface.loftWith (method) — Loft between this sketch and another sketch (or an array…
STLExportOptions (interface) [lines 545-547] [1 members]
  STLExportOptions.binary (property)
TopologyMap (interface) [lines 549-567] [9 members]
  TopologyMap.vertex (property)
  TopologyMap.edge (property)
  TopologyMap.wire (property)
  TopologyMap.face (property)
  TopologyMap.shell (property)
  TopologyMap.solid (property)
  TopologyMap.solidCompound (property)
  TopologyMap.compound (property)
  TopologyMap.shape (property)
