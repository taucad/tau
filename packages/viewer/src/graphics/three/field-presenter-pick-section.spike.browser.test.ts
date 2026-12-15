// SPIKE(wgsl-field): S-08. Picking and an analytic section on a field: the pick record equals the visible surface,
// also through a cut, and the cap matches the cross-section of the meshed reference. Disposable evidence code.
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, no-await-in-loop -- spike harness */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Color, FloatType, FrontSide, NearestFilter, RGBAFormat, RenderTarget, Vector3 } from 'three';
import type { Camera, Material } from 'three';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import { setModelPickId } from '#graphics/three/materials/model-pick.material.js';
import { createModelPickNodeMaterial } from '#graphics/three/materials/model-pick.node.js';
import {
  createOrthographic,
  createPerspective,
  createStage,
  decodeNormal,
  defaultValues,
  envelope,
  height,
  meshBracket,
  pixelRay,
  traceCpu,
  traceSlab,
  width,
  writeJson,
  writePng,
} from '#graphics/three/field-presenter-harness.spike.browser.test.js';
import type { SectionPlane, Stage } from '#graphics/three/field-presenter-harness.spike.browser.test.js';

// Declared before measuring.
const tolerance = {
  /** Pick position against the CPU trace and against the position unprojected from the scene pass depth, millimetres. */
  positionMillimetres: 0.05,
  /** Cap pixels that disagree with the meshed cross-section, away from its outline (more than one pixel). */
  capInteriorMismatch: 0,
  /** Cap pixels that disagree with the meshed cross-section anywhere, as a share of the cap. */
  capTotalMismatchShare: 0.02,
  /** Cap normal in the MRT normal target against the plane normal, degrees. */
  capNormalDegrees: 2,
};
const fieldPickId = 3;
const slabPickId = 7;
// The cut removes the half of the bracket that faces the camera: points with y < 0 (dot((0,-1,0), p) > 0).
const section: SectionPlane = { normal: [0, -1, 0], constant: 0 };

let stage: Stage;
let presenter: FieldPresenter;
let pickTarget: RenderTarget;
let slabBeauty: Material;
let slabPick: Material;
const summary: Record<string, unknown> = { tolerance };

beforeAll(async () => {
  stage = await createStage();
  presenter = createFieldPresenter(envelope);
  presenter.pickId.value = fieldPickId;
  stage.scene.add(presenter.mesh);
  // The viewer's pick target (model-gpu-pick.ts `ensureTarget`).
  pickTarget = new RenderTarget(width, height, {
    type: FloatType,
    format: RGBAFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    generateMipmaps: false,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
  });
  slabBeauty = stage.slab.material as Material;
  slabPick = createModelPickNodeMaterial(FrontSide);
  setModelPickId(stage.slab, slabPickId);
});

afterAll(async () => {
  await writeJson('s-08/evidence/summary.json', summary);
  presenter.dispose();
  pickTarget.dispose();
  stage.dispose();
});

/** Draw the pick pass as the viewer does: each object with its pick material, no override material. */
const renderPick = async (camera: Camera): Promise<Float32Array> => {
  const { renderer } = stage;
  presenter.mesh.material = presenter.pickMaterial;
  stage.slab.material = slabPick;
  const background = stage.scene.background;
  const environment = stage.scene.environment;
  stage.scene.background = null;
  renderer.setClearColor(new Color(0), 0);
  renderer.setRenderTarget(pickTarget);
  renderer.render(stage.scene, camera);
  renderer.setRenderTarget(null);
  stage.scene.background = background;
  stage.scene.environment = environment;
  presenter.mesh.material = presenter.material;
  stage.slab.material = slabBeauty;
  return (await renderer.readRenderTargetPixelsAsync(pickTarget, 0, 0, width, height)) as unknown as Float32Array;
};

type Expected = { id: number; kind: 'surface' | 'cap' | 'slab' | 'none'; world?: number[]; edge: boolean };

const expectPick = (camera: Camera, withSlab: boolean, plane?: SectionPlane): Expected[] => {
  const expected: Expected[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ray = pixelRay(camera, x, y);
      const hit = traceCpu(ray, defaultValues, plane);
      const slab = withSlab ? traceSlab(ray) : undefined;
      if (hit && (slab === undefined || hit.t <= slab)) {
        expected.push({ id: fieldPickId, kind: hit.kind, world: hit.point.map((value) => value / 1000), edge: false });
      } else if (slab === undefined) {
        expected.push({ id: 0, kind: 'none', edge: false });
      } else {
        expected.push({
          id: slabPickId,
          kind: 'slab',
          world: [0, 1, 2].map((axis) => ray.origin[axis]! + ray.direction[axis]! * slab),
          edge: false,
        });
      }
    }
  }
  // Edge: the 3x3 neighbourhood changes object or kind, or its position jumps by more than 2.5 mm.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const self = expected[y * width + x]!;
      for (let dy = -1; dy <= 1 && !self.edge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const other =
            expected[Math.min(Math.max(y + dy, 0), height - 1) * width + Math.min(Math.max(x + dx, 0), width - 1)]!;
          const jump =
            self.world && other.world ? Math.hypot(...self.world.map((value, axis) => value - other.world![axis]!)) : 0;
          if (other.kind !== self.kind || jump > 0.0025) {
            self.edge = true;
            break;
          }
        }
      }
    }
  }
  return expected;
};

/** World position of a scene-pass depth sample: the surface the user sees at that pixel. */
const unproject = (camera: Camera, pixel: number, depth: number): number[] =>
  new Vector3((((pixel % width) + 0.5) / width) * 2 - 1, 1 - ((Math.floor(pixel / width) + 0.5) / height) * 2, depth)
    .unproject(camera)
    .toArray();

const comparePick = async (
  camera: Camera,
  withSlab: boolean,
  plane?: SectionPlane,
): Promise<Record<string, unknown>> => {
  stage.slab.visible = withSlab;
  presenter.setSection(plane ? { normal: new Vector3(...plane.normal), constant: plane.constant } : undefined);
  stage.render(camera);
  const depth = await stage.readDepth();
  const pick = await renderPick(camera);
  const expected = expectPick(camera, withSlab, plane);
  let interior = 0;
  let idMismatch = 0;
  const againstCpu: number[] = [];
  const againstDepth: number[] = [];
  const kinds: Record<string, number> = { surface: 0, cap: 0, slab: 0 };
  for (const [index, pixel] of expected.entries()) {
    if (pixel.edge) {
      continue;
    }
    interior++;
    const id = pick[index * 4]!;
    if (id !== pixel.id) {
      idMismatch++;
      continue;
    }
    if (pixel.world) {
      kinds[pixel.kind]!++;
      const position = [pick[index * 4 + 1]!, pick[index * 4 + 2]!, pick[index * 4 + 3]!];
      againstCpu.push(Math.hypot(...position.map((value, axis) => value - pixel.world![axis]!)) * 1000);
      const visible = unproject(camera, index, depth[index]!);
      againstDepth.push(Math.hypot(...position.map((value, axis) => value - visible[axis]!)) * 1000);
    }
  }
  return {
    interiorPixels: interior,
    comparedPixels: againstCpu.length,
    kinds,
    idMismatch,
    pickAgainstCpuMillimetres: {
      max: Math.max(...againstCpu),
      mean: againstCpu.reduce((a, b) => a + b, 0) / againstCpu.length,
    },
    pickAgainstVisibleDepthMillimetres: {
      max: Math.max(...againstDepth),
      mean: againstDepth.reduce((a, b) => a + b, 0) / againstDepth.length,
    },
  };
};

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('field pick and section, %s camera', (name, createCamera) => {
  it('should pick the part id and the marched world position of the visible surface', async () => {
    const before = { ...stage.instrumentation.counts };
    const result = {
      camera: name,
      ...(await comparePick(createCamera(), true)),
      uncapturedErrors: stage.instrumentation.errors,
      compileErrors: await stage.instrumentation.compileErrors(),
    } as any;
    result.created = {
      shaderModules: stage.instrumentation.counts.shaderModules - before.shaderModules,
      renderPipelines: stage.instrumentation.counts.renderPipelines - before.renderPipelines,
    };
    summary[`pick-${name}`] = result;
    await writeJson(`s-08/evidence/pick-${name}.json`, result);
    expect(result.uncapturedErrors).toEqual([]);
    expect(result.compileErrors).toEqual([]);
    expect(result.kinds.surface).toBeGreaterThan(3000);
    expect(result.kinds.slab).toBeGreaterThan(1000);
    expect(result.idMismatch).toBe(0);
    expect(result.pickAgainstCpuMillimetres.max).toBeLessThanOrEqual(tolerance.positionMillimetres);
    expect(result.pickAgainstVisibleDepthMillimetres.max).toBeLessThanOrEqual(tolerance.positionMillimetres);
  });

  it('should pick through a cut and cap the field where it is negative on the plane', async () => {
    const camera = createCamera();
    const before = { ...stage.instrumentation.counts };
    const pickResult = (await comparePick(camera, false, section)) as any;
    const created = {
      shaderModules: stage.instrumentation.counts.shaderModules - before.shaderModules,
      renderPipelines: stage.instrumentation.counts.renderPipelines - before.renderPipelines,
    };
    await writePng(`s-08/evidence/section-${name}.png`, await stage.readDisplay());
    const normal = await stage.readNormal();
    const pick = await renderPick(camera);

    // The meshed reference's cross-section: marching-cubes triangles cut by the plane y = 0, even-odd in (x, z).
    const positions = meshBracket(defaultValues).getAttribute('position').array as Float32Array;
    const segments: number[][] = [];
    for (let triangle = 0; triangle < positions.length; triangle += 9) {
      const crossing: number[][] = [];
      for (let edge = 0; edge < 3; edge++) {
        const a = triangle + edge * 3;
        const b = triangle + ((edge + 1) % 3) * 3;
        const ya = positions[a + 1]!;
        const yb = positions[b + 1]!;
        if (ya < 0 !== yb < 0) {
          const mu = ya / (ya - yb);
          crossing.push([
            positions[a]! + mu * (positions[b]! - positions[a]!),
            positions[a + 2]! + mu * (positions[b + 2]! - positions[a + 2]!),
          ]);
        }
      }
      if (crossing.length === 2) {
        segments.push([...crossing[0]!, ...crossing[1]!]);
      }
    }
    const insideMesh = (x: number, z: number): boolean => {
      let crossings = 0;
      for (const [x0, z0, x1, z1] of segments as Array<[number, number, number, number]>) {
        if (z0 > z !== z1 > z && x0 + ((z - z0) / (z1 - z0)) * (x1 - x0) > x) {
          crossings++;
        }
      }
      return crossings % 2 === 1;
    };
    const { min, max } = envelope.bounds;
    const meshCap = new Uint8Array(width * height);
    const gpuCap = new Uint8Array(width * height);
    for (let index = 0; index < width * height; index++) {
      const ray = pixelRay(camera, index % width, Math.floor(index / width));
      // Where the ray crosses the plane y = 0, in millimetres; a cap shows only when the ray comes from the removed side.
      const t = -ray.origin[1]! / ray.direction[1]!;
      const x = (ray.origin[0]! + ray.direction[0]! * t) * 1000;
      const z = (ray.origin[2]! + ray.direction[2]! * t) * 1000;
      const inBounds = x > min[0]! && x < max[0]! && z > min[2]! && z < max[2]!;
      meshCap[index] = ray.origin[1]! < 0 && t > 0 && inBounds && insideMesh(x, z) ? 1 : 0;
      // The GPU cap: a field pick whose position lies on the plane (within 0.01 mm).
      gpuCap[index] = pick[index * 4] === fieldPickId && Math.abs(pick[index * 4 + 2]!) < 0.000_01 ? 1 : 0;
    }
    let capPixels = 0;
    let mismatch = 0;
    let interiorMismatch = 0;
    const capNormalAngles: number[] = [];
    const planeNormalView = new Vector3(...section.normal).transformDirection(camera.matrixWorldInverse).toArray();
    const image = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        capPixels += meshCap[index]!;
        let outline = false;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const other =
              meshCap[Math.min(Math.max(y + dy, 0), height - 1) * width + Math.min(Math.max(x + dx, 0), width - 1)];
            outline ||= other !== meshCap[index];
          }
        }
        if (meshCap[index] !== gpuCap[index]) {
          mismatch++;
          interiorMismatch += outline ? 0 : 1;
        }
        if (meshCap[index] === 1 && gpuCap[index] === 1 && !outline) {
          const decoded = decodeNormal(normal[index * 4]!, normal[index * 4 + 1]!);
          capNormalAngles.push(
            (Math.acos(
              Math.min(
                1,
                decoded[0]! * planeNormalView[0]! +
                  decoded[1]! * planeNormalView[1]! +
                  decoded[2]! * planeNormalView[2]!,
              ),
            ) *
              180) /
              Math.PI,
          );
        }
        image.set([meshCap[index]! * 255, gpuCap[index]! * 255, 0, 255], index * 4);
      }
    }
    await writePng(`s-08/evidence/cap-mesh-red-field-green-${name}.png`, image);
    const result = {
      camera: name,
      pickThroughCut: pickResult,
      cap: {
        meshedCrossSectionSegments: segments.length,
        capPixelsMeshedReference: capPixels,
        capPixelsField: gpuCap.reduce((sum, value) => sum + value, 0),
        mismatch,
        mismatchAwayFromOutline: interiorMismatch,
        mismatchShare: mismatch / Math.max(capPixels, 1),
        normalDegreesMax: Math.max(...capNormalAngles),
      },
      created,
      uncapturedErrors: stage.instrumentation.errors,
    };
    summary[`section-${name}`] = result;
    await writeJson(`s-08/evidence/section-${name}.json`, result);
    presenter.setSection(undefined);
    expect(result.uncapturedErrors).toEqual([]);
    expect(pickResult.kinds.cap).toBeGreaterThan(500);
    expect(pickResult.kinds.surface).toBeGreaterThan(500);
    expect(pickResult.idMismatch).toBe(0);
    expect(pickResult.pickAgainstCpuMillimetres.max).toBeLessThanOrEqual(tolerance.positionMillimetres);
    expect(pickResult.pickAgainstVisibleDepthMillimetres.max).toBeLessThanOrEqual(tolerance.positionMillimetres);
    expect(capPixels).toBeGreaterThan(1000);
    expect(interiorMismatch).toBeLessThanOrEqual(tolerance.capInteriorMismatch);
    expect(result.cap.mismatchShare).toBeLessThanOrEqual(tolerance.capTotalMismatchShare);
    expect(result.cap.normalDegreesMax).toBeLessThanOrEqual(tolerance.capNormalDegrees);
    // Turning the section on and off is a uniform write.
    expect(created).toEqual({ shaderModules: 0, renderPipelines: 0 });
  });
});
