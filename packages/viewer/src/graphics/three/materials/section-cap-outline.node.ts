/* oxlint-disable new-cap -- three/tsl `Fn`/`If`/`Loop`/`Break` are shader graph factories */
import { logarithmicGeometryDepth } from '#graphics/three/logarithmic-depth.js';
import { squarePixelStripCoverage } from '#graphics/three/materials/line-coverage.js';
import { namedUniformArray } from '#graphics/three/materials/named-uniform-array.js';
import { triangleWorldDerivatives } from '#graphics/three/materials/triangle-derivatives.node.js';
import { Color, DoubleSide, REVISION, WebGPUCoordinateSystem } from 'three';
import type { Vector4 } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node, NodeBuilder } from 'three/webgpu';
import {
  Break,
  cameraProjectionMatrix,
  cameraViewMatrix,
  expression,
  float,
  Fn,
  frontFacing,
  If,
  length,
  Loop,
  max,
  min,
  positionWorld,
  positionView,
  select,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import {
  maxSectionCapOutlineFaces,
  sectionCapOutlineBlending,
} from '#graphics/three/materials/section-cap-outline.material.js';
import type { SectionOutlineSurface } from '#graphics/three/materials/model-own-materials.js';
import type { SectionCapOutlineFaces } from '#graphics/three/materials/section-cap-outline.material.js';

type SectionCapOutlineNodes = Readonly<{ coverage: Node<'float'>; depth: Node<'float'> }>;

type NodesBySurface = WeakMap<SectionOutlineSurface | SectionCapOutlineFaces, SectionCapOutlineNodes>;

/** By the surface outlined, or by the faces themselves for the drawn triangles. */
const nodesByFaces = new WeakMap<SectionCapOutlineFaces, NodesBySurface>();

/** One coverage graph per face set, so every outline colour reads the same uniforms, written in place. */
const outlineNodes = (faces: SectionCapOutlineFaces, surface?: SectionOutlineSurface): SectionCapOutlineNodes => {
  const bySurface: NodesBySurface = nodesByFaces.get(faces) ?? new WeakMap();
  nodesByFaces.set(faces, bySurface);
  const existing = bySurface.get(surface ?? faces);
  if (existing) {
    return existing;
  }
  const position = surface?.world ?? (positionWorld as unknown as Node<'vec3'>);
  const isInside = surface?.isInside ?? (frontFacing.not() as unknown as Node<'bool'>);
  const settings = uniform(faces.settings);
  const eye = uniform(faces.eye);
  const forward = uniform(faces.forward);
  const planes = namedUniformArray(faces.planes as Vector4[], 'tauCapPlanes');
  const bounds = namedUniformArray(faces.bounds as Vector4[], 'tauCapBounds');
  // The geometry supplies a constant triangle normal; analytical differentials
  // cannot mix neighboring triangles when the GPU merges fragment quads.
  // `x` is the coverage, `y` how far back along the view ray the nearest crossing of a face's plane lies, or 0.
  const outline = Fn(() => {
    const point = position;
    const { dx, dy } = triangleWorldDerivatives(surface);
    const isOrthographic = forward.w.greaterThan(0.5);
    const pixelWorld = eye.w.mul(select(isOrthographic, float(1), point.sub(eye.xyz).dot(forward.xyz))).toVar();
    const ray = select(isOrthographic, forward.xyz, point.sub(eye.xyz)).toVar();
    const result = vec2(0, 0).toVar();
    Loop(maxSectionCapOutlineFaces, ({ i }) => {
      If(float(i).greaterThanEqual(settings.x), () => {
        Break();
      });
      const plane = planes.element(i);
      const bound = bounds.element(i);
      const gradient = vec2(dx.dot(plane.xyz), dy.dot(plane.xyz)).toVar();
      const slope = length(gradient).toVar();
      const distance = point.dot(plane.xyz).sub(plane.w).toVar();
      If(slope.greaterThan(pixelWorld.mul(0.02)).and(point.dot(bound.xyz).sub(bound.w).greaterThanEqual(0)), () => {
        const pixels = distance.negate().div(slope).toVar();
        const support = gradient.x.abs().add(gradient.y.abs()).div(slope).mul(0.5).toVar();
        // These meshes cover whole surfaces; evaluate exact area only inside the strip's pixel footprint.
        If(pixels.greaterThan(support.negate()).and(pixels.lessThan(settings.y.add(support))), () => {
          const halfWidth = settings.y.mul(0.5);
          const faceCoverage = squarePixelStripCoverage(gradient.div(slope), pixels.sub(halfWidth), halfWidth).toVar();
          result.x.assign(max(result.x, faceCoverage));
          const along = ray.dot(plane.xyz).toVar();
          If(faceCoverage.greaterThan(0).and(isInside).and(along.lessThan(0)), () => {
            result.y.assign(min(result.y, distance.negate().div(along)));
          });
        });
      });
    });
    return result;
  })();
  const coverage = outline.x;
  // The crossing's depth in the renderer's own convention; a fragment with no crossing keeps its own.
  const depth = Fn((builder: NodeBuilder) => {
    // Reprojecting interpolated world position can round to a different depth
    // than the rasterizer. Preserve geometric depth unless the rim actually
    // moves to a cap-plane crossing; no extra coplanar bias belongs on the line.
    const fragmentCoordinate = builder.getFragCoord();
    // Three r184 exposes only the xy swizzle; retain the backend's builtin declaration
    // and select z. Fail closed if a Three upgrade changes this code-generation seam.
    if (REVISION !== '184' || !fragmentCoordinate.endsWith('.xy')) {
      throw new Error('Requalify section-outline raster depth for this Three revision');
    }
    const original = builder.renderer.logarithmicDepthBuffer
      ? logarithmicGeometryDepth((surface?.view ?? positionView).z)
      : (surface?.depth ?? (expression(`${fragmentCoordinate.slice(0, -2)}z`, 'float') as unknown as Node<'float'>));
    const result = original.toVar();
    If(outline.y.lessThan(0), () => {
      const ray = select(forward.w.greaterThan(0.5), forward.xyz, position.sub(eye.xyz));
      const view = cameraViewMatrix.mul(vec4(position.add(ray.mul(outline.y)), 1)).toVar();
      if (builder.renderer.logarithmicDepthBuffer) {
        result.assign(logarithmicGeometryDepth(view.z));
      } else {
        const clip = cameraProjectionMatrix.mul(view).toVar();
        const ndc = clip.z.div(clip.w);
        result.assign(builder.renderer.coordinateSystem === WebGPUCoordinateSystem ? ndc : ndc.mul(0.5).add(0.5));
      }
    });
    return result;
  })();
  const nodes = { coverage, depth };
  bySurface.set(surface ?? faces, nodes);
  return nodes;
};

/**
 * The WebGPU cap outline in one colour, mirroring `section-cap-outline.material.ts`.
 *
 * @param faces - The faces of the caps, whose uniforms every colour reads.
 * @param color - The line's colour, as an sRGB hex.
 * @param surface - The surface to outline, for a mesh whose geometry is not the surface it shows.
 */
export const createSectionCapOutlineNodeMaterial = (
  faces: SectionCapOutlineFaces,
  color: number,
  surface?: SectionOutlineSurface,
): MeshBasicNodeMaterial => {
  const material = new MeshBasicNodeMaterial({
    name: surface === undefined ? 'TauSectionCapOutline' : `TauSectionCapOutline-${surface.name}`,
    side: surface?.side ?? DoubleSide,
    ...sectionCapOutlineBlending,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  material.lights = false;
  material.colorNode = uniform(new Color(color));
  const { coverage, depth } = outlineNodes(faces, surface);
  if (surface !== undefined) {
    material.positionNode = surface.position;
  }
  material.opacityNode = coverage;
  material.maskNode = Fn(() => {
    const covered = coverage.greaterThan(0);
    const visible = surface === undefined ? covered : covered.and(surface.mask);
    // The owner adds padded clipping to this mask. Reject the rest of the
    // source surface before that work; TSL eagerly builds both AND operands.
    visible.not().discard();
    return visible;
  })();
  material.depthNode = depth;
  return material;
};
