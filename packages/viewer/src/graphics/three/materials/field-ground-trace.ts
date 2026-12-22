/* oxlint-disable new-cap -- TSL's node factories are capitalised. */
import { Color, FloatType, NearestFilter, NoBlending, NoColorSpace, RGBAFormat, RenderTarget, Vector3 } from 'three';
import type { Matrix4 } from 'three';
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import type { Node, Renderer, UniformNode } from 'three/webgpu';
import { float, floor, screenCoordinate, step, uniform, vec2, vec4 } from 'three/tsl';
import { createHeightfieldCaster, groundCasterBounds } from '#graphics/three/ground/ground-caster.js';
import type { GroundCaster } from '#graphics/three/ground/ground-caster.js';
import type { GroundBasis, GroundBounds } from '#graphics/three/ground/ground-frame.js';
import type { FieldPixelRay } from '#graphics/three/materials/field-frame.js';

/**
 * Cells per side of the grid a field's ground caster samples over its bounds' footprint. The bake blurs the shadow
 * over several percent of the part, and its contact seam over about one percent, so a cell of 1/64 of the footprint
 * stays under both. 64 also keeps a readback row of the trace target (two grids side by side, 16 bytes a texel) a
 * multiple of 256 bytes, so it reads back unpadded.
 *
 * @public
 */
export const fieldGroundResolution = 64;

/**
 * What the ground trace reads from its presenter: placement and bounds, as the trace frame reads them.
 *
 * @public
 */
export type FieldGroundSource = Readonly<{
  moduleToWorld: () => Matrix4;
  boundsMin: UniformNode<'vec3', Vector3>;
  boundsMax: UniformNode<'vec3', Vector3>;
}>;

/**
 * The ground trace of one presented field.
 *
 * @public
 */
export type FieldGroundTrace = Readonly<{
  /**
   * Trace the field top down and bottom up over its footprint on the floor `basis`, read the spans back, and close them
   * into a caster in world units.
   */
  trace: (renderer: Renderer, basis: GroundBasis) => Promise<GroundCaster | undefined>;
  /**
   * The world bounds of what the last trace found, a cell wider, since the surface runs on past the outermost cell
   * centres; `undefined` until a trace found something. Declared bounds are often several times the solid.
   */
  measured: () => GroundBounds | undefined;
  /** Ground trace passes drawn since the trace was created. Diagnostics and tests. */
  traces: () => number;
  /** The trace target, for diagnostics and tests. */
  target: RenderTarget;
  dispose: () => void;
}>;

const boxCorners = [0, 1].flatMap((z) => [0, 1].flatMap((y) => [0, 1].map((x) => [x, y, z] as const)));

const toVector3 = (value: readonly number[]): Vector3 => new Vector3(value[0], value[1], value[2]);

/**
 * Create the ground trace of one field: one fixed-size `rgba32float` target, two grids wide, and one fragment pass that
 * marches the field down a vertical line through each cell centre of the left grid and up through each of the right
 * grid. `build` is the presenter's own `tau_trace` call for a ray (the march, the step rules, the bounds clip and the
 * unresolved-ray policy of the picture), and returns `(t, kind, …)`. Nothing here is created per trace.
 *
 * @param source - The presenter's placement and bounds.
 * @param build - The trace call for one ray, in module millimetres.
 * @returns The ground trace.
 * @public
 */
export function createFieldGroundTrace(
  source: FieldGroundSource,
  build: (ray: FieldPixelRay) => Node<'vec4'>,
): FieldGroundTrace {
  const columns = fieldGroundResolution;
  const target = new RenderTarget(2 * columns, columns, {
    depthBuffer: false,
    samples: 0,
    type: FloatType,
    format: RGBAFormat,
  });
  target.texture.name = 'TauFieldGround';
  target.texture.minFilter = NearestFilter;
  target.texture.magFilter = NearestFilter;
  target.texture.generateMipmaps = false;
  target.texture.colorSpace = NoColorSpace;

  // The top-down ray of cell (0, 0) starts at `origin`; the next cell along `across` is `stepAcross` on, along `along`
  // `stepAlong`. All in module millimetres; the bottom-up ray of a cell starts `lift` further down and runs up.
  const origin = uniform(new Vector3());
  const stepAcross = uniform(new Vector3());
  const stepAlong = uniform(new Vector3());
  const down = uniform(new Vector3(0, 0, -1));
  const lift = uniform(1);
  const footprint = uniform(1);
  const cell = floor(screenCoordinate.xy);
  // 1 in the right grid (bottom up), 0 in the left (top down).
  const isBelow = step(float(columns), cell.x);
  const column = cell.x.sub(isBelow.mul(columns));
  const above = origin.add(stepAcross.mul(column)).add(stepAlong.mul(cell.y));
  const hit = build({
    ro: above.add(down.mul(lift).mul(isBelow)) as unknown as Node<'vec3'>,
    rd: down.mul(float(1).sub(isBelow.mul(2))) as unknown as Node<'vec3'>,
    far: lift as unknown as Node<'float'>,
    // An orthographic pixel: the cell's width at every distance.
    cone: vec2(footprint, float(0)),
  });
  const material = new NodeMaterial();
  material.name = 'TauFieldGround';
  material.blending = NoBlending;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  material.premultipliedAlpha = false;
  material.fragmentNode = vec4(hit.x, hit.y, 0, 1);
  const quad = new QuadMesh(material);
  quad.name = 'TauFieldGround';

  let traceCount = 0;
  let measured: GroundBounds | undefined;
  const clearColor = Object.assign(new Color(), { a: 1 }) as unknown as Parameters<Renderer['getClearColor']>[0];
  const corner = new Vector3();

  const trace = async (renderer: Renderer, basis: GroundBasis): Promise<GroundCaster | undefined> => {
    const across = toVector3(basis.across);
    const along = toVector3(basis.along);
    const up = toVector3(basis.up);
    const moduleToWorld = source.moduleToWorld().clone();
    const worldToModule = moduleToWorld.clone().invert();
    const min = source.boundsMin.value;
    const max = source.boundsMax.value;
    // The bounds' extent on the floor and along up, from its eight corners in world units.
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const [x, y, z] of boxCorners) {
      corner.set(x ? max.x : min.x, y ? max.y : min.y, z ? max.z : min.z).applyMatrix4(moduleToWorld);
      for (const [axis, direction] of [across, along, up].entries()) {
        const level = corner.dot(direction);
        low[axis] = Math.min(low[axis]!, level);
        high[axis] = Math.max(high[axis]!, level);
      }
    }
    const step: [number, number] = [(high[0]! - low[0]!) / columns, (high[1]! - low[1]!) / columns];
    // A similarity: one world unit along any direction is this many module millimetres.
    const scale = worldToModule.getMaxScaleOnAxis();
    if (!(step[0] > 0) || !(step[1] > 0) || !(scale > 0) || !Number.isFinite(scale)) {
      return undefined;
    }
    // The rays start a little outside the bounds; the trace clips them to the bounds before the field is called.
    const pad = 0.01 * (high[2]! - low[2]!) + 1e-6 * Math.hypot(...step);
    const start: [number, number] = [low[0]! + step[0] / 2, low[1]! + step[1] / 2];
    const topLevel = high[2]! + pad;
    const bottomLevel = low[2]! - pad;
    origin.value
      .copy(across)
      .multiplyScalar(start[0])
      .addScaledVector(along, start[1])
      .addScaledVector(up, topLevel)
      .applyMatrix4(worldToModule);
    stepAcross.value
      .copy(across)
      .transformDirection(worldToModule)
      .multiplyScalar(step[0] * scale);
    stepAlong.value
      .copy(along)
      .transformDirection(worldToModule)
      .multiplyScalar(step[1] * scale);
    down.value.copy(up).negate().transformDirection(worldToModule);
    lift.value = (topLevel - bottomLevel) * scale;
    footprint.value = Math.max(step[0], step[1]) * scale;

    const previousTarget = renderer.getRenderTarget();
    const previousMrt = renderer.getMRT();
    const previousAutoClear = renderer.autoClear;
    const previousClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(clearColor);
    try {
      renderer.setRenderTarget(target);
      renderer.setMRT(null);
      renderer.autoClear = true;
      renderer.setClearColor(0x00_00_00, 0);
      quad.render(renderer);
      traceCount += 1;
    } finally {
      renderer.setClearColor(clearColor, previousClearAlpha);
      renderer.autoClear = previousAutoClear;
      renderer.setMRT(previousMrt);
      renderer.setRenderTarget(previousTarget);
    }
    const texels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, 2 * columns, columns)) as Float32Array;
    const top = new Float32Array(columns * columns).fill(Number.NaN);
    const bottom = new Float32Array(columns * columns).fill(Number.NaN);
    let solid = 0;
    for (let row = 0; row < columns; row++) {
      for (let column = 0; column < columns; column++) {
        const above = (row * 2 * columns + column) * 4;
        const below = above + columns * 4;
        // Kind 0 is a proven miss; the surface (1) and an unresolved ray (2 never: the ground trace has no section; 3)
        // are surface, as the picture draws them.
        const isTop = texels[above + 1]! > 0.5;
        const isBottom = texels[below + 1]! > 0.5;
        if (!isTop && !isBottom) {
          continue;
        }
        const topHeight = topLevel - texels[above]! / scale;
        const bottomHeight = bottomLevel + texels[below]! / scale;
        // A cell only one ray found (a grazing silhouette) is a span of no height.
        const cell = row * columns + column;
        const cellTop = isTop ? topHeight : bottomHeight;
        top[cell] = cellTop;
        bottom[cell] = isBottom ? Math.min(bottomHeight, cellTop) : cellTop;
        solid += 1;
      }
    }
    if (solid === 0) {
      return undefined;
    }
    const caster = createHeightfieldCaster({
      basis,
      origin: start,
      step,
      columns,
      rows: columns,
      top,
      bottom,
    });
    if (caster.triangles === 0) {
      return undefined;
    }
    const found = groundCasterBounds(caster);
    const cell = Math.max(...step);
    const [minX, minY, minZ] = found.min;
    const [maxX, maxY, maxZ] = found.max;
    measured = {
      min: [minX - cell, minY - cell, minZ - cell],
      max: [maxX + cell, maxY + cell, maxZ + cell],
    };
    return caster;
  };

  return {
    trace,
    measured: () => measured,
    traces: () => traceCount,
    target,
    dispose() {
      target.dispose();
      material.dispose();
    },
  };
}
