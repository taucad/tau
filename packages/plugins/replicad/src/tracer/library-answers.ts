/**
 * What the Replicad library answers a script, and what of it a parameter may change (D27).
 *
 * The library's seam reports numbers: they come back as scalars. Any other answer (a boolean, text, nothing, a list, what an
 * object is) can decide a branch as well, and the default for it is the tracer's own: the parameters behind the object
 * that was asked escape. Kept are only the answers listed here, which are the same whatever the parameters are: a member
 * that always gives an object of the library, one that gives nothing, or one that gives a fixed set of reported numbers.
 * A raw OpenCascade or Manifold object is outside the trace altogether, so every parameter escapes.
 * `library-answers.test.ts` holds the lists to the library's declarations.
 *
 * @internal
 */
import { isKernelObject, isScalar } from '@taucad/scalar-core/tracer';
import type { KernelAnswer } from '@taucad/scalar-core/tracer';

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/u).filter(Boolean));

/** Members and functions that give an object of the library in every case, or throw. @internal */
export const objectAnswers = words(`
  addHolesInFace add and approximate asOriginal asShape3D assembleWire atAngleWith atDistance atPoint
  basicFaceExtrusion bezierCurveTo blueprint boundingBox buildWire bulgeArc bulgeArcTo cast center chamfer clone close
  closeWithCustomCorner closeWithMirror complexExtrude compoundShapes containsPoint coordSystemChange createAssembly
  createNamedPlane cross cubicBezierCurveTo curve customCorner cut cutAll defaultDirection defaultOrigin
  deserializeDrawing deserializeShape direction done draft draw drawCircle drawEllipse drawFaceOutline
  drawParametricFunction drawPointsInterpolation drawPolysides drawRectangle drawRoundedRectangle drawSingleCircle
  drawSingleEllipse drawText either ellipse ellipseTo endPoint extrude extrudeFaceUntil extrudeUntil face faces fillet
  findEdge findFace firstPoint flipOrientation fuse fuseAll genericSweep getCenter getSingleFace hBulgeArc hLine hLineTo
  hSagittaArc halfEllipse halfEllipseTo hull inBox inDirection inList inPlane inShape intersect intersectAll inverse
  inverted line lineTo loft loftWith lookAt lookFromPlane makeBSplineApproximation makeBaseBox makeBezierCurve makeBox
  makeCircle makeCompound makeCylinder makeDirVector makeEllipse makeEllipseArc makeEllipsoid makeFace makeHelix
  makeLine makeNewFaceWithinFace makeNonPlanarFace makeOffset makePlane makePlaneFromFace makePolygon makeSolid
  makeSphere makeTangentArc makeThreePointArc makeVertex measureShapeLinearProperties measureShapeSurfaceProperties
  measureShapeVolumeProperties meshShape mirror movePointerTo multiply near normalAt normalize normalized not ofAngle
  ofCurveType ofLength ofSurfaceType offset offset2D organiseBlueprints origin outerSketch outerWire parallelTo pivot
  plane pointAt pointOnSurface pointer polarLine polarLineTo polysidesBlueprint position projectToPlane punchHole
  quadraticBezierCurveTo refine refineToLength refineToTolerance revolution revolve rotate rotate2DAxes
  roundedRectangleBlueprint sagittaArc sagittaArcTo scale setPosition setXAxis setYAxis shell simplify sketchCircle
  sketchEllipse sketchFaceOffset sketchHelix sketchOnFace sketchOnPlane sketchParametricFunction sketchPolysides
  sketchRectangle sketchRoundedRectangle sketchText smoothSpline smoothSplineTo startPoint stretch sub subFace
  supportExtrude surface sweepSketch tangentArc tangentArcTo tangentAt tangentLine textBlueprints threePointsArc
  threePointsArcTo toLocalCoords toWorldCoords translate translateTo translateX translateY translateZ twistExtrude
  vBulgeArc vLine vLineTo vSagittaArc weldShellsAndFaces when wire wires withinDistance xAxis xDir yAxis yDir zDir
`);

/** Members and functions that give the same number of parts in every case: reported numbers, or library objects. @internal */
export const fixedAnswers = words(`
  UVBounds asTuple bounds center centerOfMass complexExtrude drawProjection firstPoint genericSweep lastPoint outsidePoint
  penPosition tangentAt toTuple twistExtrude uvCoordinates value
`);

/** Members and functions that give nothing in every case. @internal */
export const silentAnswers = words('add autoAxes delete releaseFinderClauseLog reverse saveCurve setOrigin2d');

/** Members read without a call whose answer the seam does not report: a pattern in a script that reads one hides it. @internal */
export const hiddenMembers = words(`
  _alive _baseFace _boundingBox _bounds _chamfer _changed _check _defaultDirection _defaultOrigin _draft
  _guessedOrientation _mirrorWire _nextCorner _normalizingLength _orientation _origin _readCurve _resources _set
  _shell _sweepSketch _vec _wrapped _x _y _z baseFace blueprints curveType curves distanceFromCurve
  distanceFromPoint edges faces filters firstPoint geomType globalToLocal innerCurve innerShape innerSketches
  isClosed isEmpty isNull isPeriodic localToGlobal oc orientation pendingCurves pendingEdges pointer repr sketches
  solids surfaceType wires wrapped
`);

/** Where an answer leaves the trace. @internal */
export type AnswerVerdict =
  /** It is the same whatever the parameters are. */
  | 'settled'
  /** The parameters behind what was asked and given may change it. */
  | 'escapes'
  /** It gives access to objects the trace cannot follow. */
  | 'leaks';

/**
 * Judge one answer of the library.
 * @param event - The answer, as the scalar runtime reports it.
 * @param isListed - Whether a value is a face, an edge, a wire or a solid, or a list of them, that the seam reported (`elements`).
 * @returns What it means for the trace.
 * @internal
 */
export const judgeAnswer = (
  { member, kind, answer, hasThrown }: KernelAnswer,
  isListed: (value: WeakKey) => boolean,
): AnswerVerdict => {
  const name = String(member);
  if (hasThrown === true || kind === 'test') {
    return 'escapes';
  }
  if (kind === 'write' || isScalar(answer)) {
    return 'settled';
  }
  if (typeof answer === 'object' && answer !== null && isListed(answer)) {
    // The parameters behind the shape are limited where the reading is recorded.
    return 'settled';
  }
  if (isKernelObject(answer)) {
    return objectAnswers.has(name) || name.startsWith('new ') ? 'settled' : 'escapes';
  }
  if (typeof answer !== 'object' || answer === null) {
    return answer === undefined && silentAnswers.has(name) ? 'settled' : 'escapes';
  }
  const pending: unknown[] = [answer];
  let isWhole = fixedAnswers.has(name);
  for (const item of pending) {
    if (typeof item === 'function') {
      return 'leaks';
    }
    if (typeof item !== 'object' || item === null) {
      isWhole = false;
    } else if (!isScalar(item) && !isKernelObject(item)) {
      const prototype = Object.getPrototypeOf(item) as unknown;
      if (prototype !== Array.prototype && prototype !== Object.prototype && !ArrayBuffer.isView(item)) {
        return 'leaks';
      }
      if (ArrayBuffer.isView(item)) {
        isWhole = false;
      } else {
        for (const held of Object.values(item)) {
          pending.push(held);
        }
      }
    }
  }
  return isWhole ? 'settled' : 'escapes';
};
