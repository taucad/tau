// SPIKE(wgsl-field): S-02. Host glue plus a contract module raymarched inside the scene pass: depth, normals and
// mesh-matching shading in both cameras, by offscreen readback. Disposable evidence code.
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, no-await-in-loop -- spike harness */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { Camera, Mesh } from 'three';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import {
  createMeshedBracket,
  createOrthographic,
  createPerspective,
  createStage,
  decodeNormal,
  defaultValues,
  depthToViewZ,
  envelope,
  height,
  normalCpu,
  pixelRay,
  traceCpu,
  traceSlab,
  width,
  writeJson,
  writePng,
  writeText,
} from '#graphics/three/field-presenter-harness.spike.browser.test.js';
import type { Stage } from '#graphics/three/field-presenter-harness.spike.browser.test.js';

// Tolerances, declared before any measurement was taken.
const tolerance = {
  /** View-space distance between the depth buffer and the CPU trace on interior pixels, millimetres. */
  depthMillimetres: 0.05,
  /** Angle between the MRT normal and the analytic normal on the plate top and the boss side, degrees. */
  normalDegrees: 2,
  /** Field against meshed reference, linear scene-pass beauty, interior pixels: mean and 99th percentile absolute difference. */
  linearMean: 0.01,
  linearP99: 0.04,
  /** The same on tone-mapped sRGB bytes. */
  displayMean: 2,
  displayP99: 8,
  /** Share of interior pixels allowed to disagree on which object is in front. */
  occlusionMismatchShare: 0,
};

let stage: Stage;
let presenter: FieldPresenter;
let meshed: Mesh;
const summary: Record<string, unknown> = { tolerance };

beforeAll(async () => {
  stage = await createStage();
  presenter = createFieldPresenter(envelope);
  meshed = createMeshedBracket(defaultValues);
  meshed.visible = false;
  stage.scene.add(presenter.mesh, meshed);
});

afterAll(async () => {
  await writeJson('s-02/evidence/summary.json', summary);
  presenter.dispose();
  stage.dispose();
});

type Expected = { kind: 'field' | 'slab' | 'none'; viewZ: number; point?: number[]; edge: boolean };

/** Per-pixel CPU expectation: which object is in front and its view-space z (metres). */
const expectScene = (camera: Camera): Expected[] => {
  const inverse = camera.matrixWorldInverse;
  const viewZ = (ray: { origin: number[]; direction: number[] }, t: number): number =>
    new Vector3(...ray.origin).addScaledVector(new Vector3(...ray.direction), t).applyMatrix4(inverse).z;
  const expected: Expected[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ray = pixelRay(camera, x, y);
      const hit = traceCpu(ray, defaultValues);
      const slab = traceSlab(ray);
      if (hit && (slab === undefined || hit.t <= slab)) {
        expected.push({ kind: 'field', viewZ: viewZ(ray, hit.t), point: hit.point, edge: false });
      } else if (slab === undefined) {
        expected.push({ kind: 'none', viewZ: 0, edge: false });
      } else {
        expected.push({ kind: 'slab', viewZ: viewZ(ray, slab), edge: false });
      }
    }
  }
  // An edge pixel is one whose 3x3 neighbourhood changes object, jumps in depth by more than 2.5 mm or turns its
  // normal by more than 20 degrees (a crease, which marching cubes rounds off in the meshed reference).
  const normals = expected.map((pixel) => (pixel.point ? normalCpu(pixel.point, defaultValues) : undefined));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const self = expected[y * width + x]!;
      const selfNormal = normals[y * width + x];
      for (let dy = -1; dy <= 1 && !self.edge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const at = Math.min(Math.max(y + dy, 0), height - 1) * width + Math.min(Math.max(x + dx, 0), width - 1);
          const other = expected[at]!;
          const otherNormal = normals[at];
          const turned =
            selfNormal && otherNormal
              ? selfNormal[0]! * otherNormal[0]! + selfNormal[1]! * otherNormal[1]! + selfNormal[2]! * otherNormal[2]! <
                Math.cos((20 * Math.PI) / 180)
              : false;
          if (other.kind !== self.kind || Math.abs(other.viewZ - self.viewZ) > 0.0025 || turned) {
            self.edge = true;
            break;
          }
        }
      }
    }
  }
  return expected;
};

const percentile = (values: number[], share: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
};

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('field presenter in the scene pass, %s camera', (name, createCamera) => {
  it('should write depth, normals and shading that match the CPU trace and the meshed bracket', async () => {
    const camera = createCamera();
    const before = { ...stage.instrumentation.counts };
    const started = performance.now();

    // Field in the scene.
    presenter.mesh.visible = true;
    meshed.visible = false;
    stage.render(camera);
    const fieldLinear = await stage.readLinear();
    const firstFrameMs = performance.now() - started;
    const fieldDepth = await stage.readDepth();
    const fieldNormal = await stage.readNormal();
    const fieldDisplay = await stage.readDisplay();
    await writePng(`s-02/evidence/field-${name}.png`, fieldDisplay);

    // Meshed reference in the same scene, same lights, same pass.
    presenter.mesh.visible = false;
    meshed.visible = true;
    stage.render(camera);
    const meshLinear = await stage.readLinear();
    const meshDepth = await stage.readDepth();
    const meshNormal = await stage.readNormal();
    const meshDisplay = await stage.readDisplay();
    await writePng(`s-02/evidence/mesh-${name}.png`, meshDisplay);
    const after = { ...stage.instrumentation.counts };

    const expected = expectScene(camera);
    const clearDepth = fieldDepth[0]!;

    // (a) Depth and occlusion against the CPU trace.
    let interior = 0;
    let occlusionMismatch = 0;
    const depthErrors: number[] = [];
    const meshDepthErrors: number[] = [];
    const classify = (linear: Float32Array, depth: Float32Array, index: number): 'field' | 'slab' | 'none' => {
      if (depth[index] === clearDepth) {
        return 'none';
      }
      // The slab is red: its red channel dominates. The bracket is blue or brass.
      const r = linear[index * 4]!;
      const g = linear[index * 4 + 1]!;
      const b = linear[index * 4 + 2]!;
      return r > 2.5 * g && r > 2.5 * b ? 'slab' : 'field';
    };
    for (const [index, pixel] of expected.entries()) {
      if (pixel.edge) {
        continue;
      }
      interior++;
      if (classify(fieldLinear, fieldDepth, index) !== pixel.kind) {
        occlusionMismatch++;
        continue;
      }
      if (pixel.kind === 'field') {
        depthErrors.push(Math.abs(depthToViewZ(camera, fieldDepth[index]!) - pixel.viewZ) * 1000);
        meshDepthErrors.push(Math.abs(depthToViewZ(camera, meshDepth[index]!) - pixel.viewZ) * 1000);
      }
    }

    // (b) Normals at analytic spots: the plate's flat top (z = 8 mm, normal +z) and the boss side (radius 14 mm, radial).
    camera.updateMatrixWorld(true);
    const toView = (n: number[]): number[] => new Vector3(...n).transformDirection(camera.matrixWorldInverse).toArray();
    const angle = (a: number[], b: number[]): number =>
      (Math.acos(Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!)) * 180) / Math.PI;
    const normalAngles: Record<'plateTop' | 'bossSide' | 'all', number[]> = { plateTop: [], bossSide: [], all: [] };
    const meshNormalAngles: number[] = [];
    for (const [index, pixel] of expected.entries()) {
      if (pixel.edge || pixel.kind !== 'field' || !pixel.point) {
        continue;
      }
      const [px, py, pz] = pixel.point as [number, number, number];
      const radius = Math.hypot(px, py);
      const decoded = decodeNormal(fieldNormal[index * 4]!, fieldNormal[index * 4 + 1]!);
      const cpu = toView(normalCpu(pixel.point, defaultValues));
      normalAngles.all.push(angle(decoded, cpu));
      meshNormalAngles.push(angle(decodeNormal(meshNormal[index * 4]!, meshNormal[index * 4 + 1]!), cpu));
      if (Math.abs(pz - 8) < 0.01 && radius > 20 && Math.abs(px) < 26 && Math.abs(py) < 16) {
        normalAngles.plateTop.push(angle(decoded, toView([0, 0, 1])));
      }
      if (Math.abs(radius - 14) < 0.01 && pz > 13 && pz < 19) {
        normalAngles.bossSide.push(angle(decoded, toView([px / radius, py / radius, 0])));
      }
    }

    // (c) Shading: field against the meshed bracket on interior bracket pixels.
    const linearDifferences: number[] = [];
    const displayDifferences: number[] = [];
    const difference = new Uint8ClampedArray(width * height * 4);
    for (const [index, pixel] of expected.entries()) {
      let worst = 0;
      for (let channel = 0; channel < 3; channel++) {
        const linear = Math.abs(fieldLinear[index * 4 + channel]! - meshLinear[index * 4 + channel]!);
        const display = Math.abs(fieldDisplay[index * 4 + channel]! - meshDisplay[index * 4 + channel]!);
        worst = Math.max(worst, display);
        if (!pixel.edge && pixel.kind === 'field') {
          linearDifferences.push(linear);
          displayDifferences.push(display);
        }
      }
      difference.set([Math.min(255, worst * 8), pixel.edge ? 60 : 0, 0, 255], index * 4);
    }
    await writePng(`s-02/evidence/difference-x8-${name}.png`, difference);

    const mean = (values: number[]): number =>
      values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
    const result = {
      camera: name,
      pixels: width * height,
      interiorPixels: interior,
      fieldPixels: depthErrors.length,
      occlusionMismatch,
      depthMillimetres: { max: Math.max(...depthErrors), p99: percentile(depthErrors, 0.99), mean: mean(depthErrors) },
      meshDepthMillimetres: { max: Math.max(...meshDepthErrors), p99: percentile(meshDepthErrors, 0.99) },
      normalDegrees: {
        plateTop: { count: normalAngles.plateTop.length, max: Math.max(...normalAngles.plateTop) },
        bossSide: { count: normalAngles.bossSide.length, max: Math.max(...normalAngles.bossSide) },
        allInterior: {
          count: normalAngles.all.length,
          p99: percentile(normalAngles.all, 0.99),
          max: Math.max(...normalAngles.all),
        },
        meshedReferenceAllInterior: { p99: percentile(meshNormalAngles, 0.99), max: Math.max(...meshNormalAngles) },
      },
      shading: {
        linear: {
          mean: mean(linearDifferences),
          p99: percentile(linearDifferences, 0.99),
          max: Math.max(...linearDifferences),
        },
        display: {
          mean: mean(displayDifferences),
          p99: percentile(displayDifferences, 0.99),
          max: Math.max(...displayDifferences),
        },
      },
      created: {
        shaderModules: after.shaderModules - before.shaderModules,
        renderPipelines: after.renderPipelines - before.renderPipelines,
      },
      firstFrameMsSoftware: firstFrameMs,
      uncapturedErrors: stage.instrumentation.errors,
      compileErrors: await stage.instrumentation.compileErrors(),
    };
    summary[name] = result;
    await writeJson(`s-02/evidence/result-${name}.json`, result);

    expect(result.uncapturedErrors).toEqual([]);
    expect(result.compileErrors).toEqual([]);
    expect(result.fieldPixels).toBeGreaterThan(3000);
    expect(occlusionMismatch / interior).toBeLessThanOrEqual(tolerance.occlusionMismatchShare);
    expect(result.depthMillimetres.max).toBeLessThanOrEqual(tolerance.depthMillimetres);
    expect(normalAngles.plateTop.length).toBeGreaterThan(50);
    expect(normalAngles.bossSide.length).toBeGreaterThan(50);
    expect(result.normalDegrees.plateTop.max).toBeLessThanOrEqual(tolerance.normalDegrees);
    expect(result.normalDegrees.bossSide.max).toBeLessThanOrEqual(tolerance.normalDegrees);
    expect(result.shading.linear.mean).toBeLessThanOrEqual(tolerance.linearMean);
    expect(result.shading.linear.p99).toBeLessThanOrEqual(tolerance.linearP99);
    expect(result.shading.display.mean).toBeLessThanOrEqual(tolerance.displayMean);
    expect(result.shading.display.p99).toBeLessThanOrEqual(tolerance.displayP99);
  });
});

describe.each([
  ['perspective', createPerspective],
  ['orthographic', createOrthographic],
] as const)('overlay phase over the field, %s camera', (name, createCamera) => {
  it('should hide the grid and feed ambient occlusion exactly as the meshed bracket does', async () => {
    const camera = createCamera();
    const capture = async (field: boolean): Promise<{ overlay: Uint8Array; ao: Float32Array }> => {
      presenter.mesh.visible = field;
      meshed.visible = !field;
      stage.render(camera);
      stage.renderOverlay(camera);
      stage.renderAo(camera);
      return { overlay: await stage.readOverlay(), ao: await stage.readAo() };
    };
    const field = await capture(true);
    const mesh = await capture(false);
    await writePng(`s-02/evidence/grid-field-${name}.png`, field.overlay);
    const expected = expectScene(camera);
    const isGrid = (pixels: Uint8Array, index: number): boolean =>
      pixels[index * 4 + 1]! > 150 && pixels[index * 4]! < 110 && pixels[index * 4 + 2]! < 110;
    let gridOverBracket = 0;
    let gridVisible = 0;
    let maskDifference = 0;
    let bracketInFrontOfPlane = 0;
    const aoDifferences: number[] = [];
    let aoFieldSum = 0;
    for (const [index, pixel] of expected.entries()) {
      if (pixel.edge) {
        continue;
      }
      const ray = pixelRay(camera, index % width, Math.floor(index / width));
      // The grid plane is z = 0 in the world.
      const plane = Math.abs(ray.direction[2]!) < 1e-9 ? Infinity : -ray.origin[2]! / ray.direction[2]!;
      const planeViewZ =
        plane > 0 && Number.isFinite(plane)
          ? new Vector3(...ray.origin)
              .addScaledVector(new Vector3(...ray.direction), plane)
              .applyMatrix4(camera.matrixWorldInverse).z
          : -Infinity;
      const fieldGrid = isGrid(field.overlay, index);
      gridVisible += fieldGrid ? 1 : 0;
      maskDifference += fieldGrid === isGrid(mesh.overlay, index) ? 0 : 1;
      // View z is negative in front of the camera: the bracket hides the plane when it is nearer by 0.2 mm or more.
      if (pixel.kind === 'field' && pixel.viewZ > planeViewZ + 0.0002) {
        bracketInFrontOfPlane++;
        gridOverBracket += fieldGrid ? 1 : 0;
      }
      if (pixel.kind === 'field') {
        aoDifferences.push(Math.abs(field.ao[index * 4]! - mesh.ao[index * 4]!));
        aoFieldSum += field.ao[index * 4]!;
      }
    }
    const result = {
      camera: name,
      gridPixelsVisible: gridVisible,
      bracketPixelsInFrontOfGridPlane: bracketInFrontOfPlane,
      gridPixelsDrawnOverBracket: gridOverBracket,
      gridMaskDifferenceFieldAgainstMesh: maskDifference,
      ambientOcclusion: {
        fieldMean: aoFieldSum / Math.max(aoDifferences.length, 1),
        meanAbsoluteDifference:
          aoDifferences.reduce((sum, value) => sum + value, 0) / Math.max(aoDifferences.length, 1),
        p99: percentile(aoDifferences, 0.99),
      },
      uncapturedErrors: stage.instrumentation.errors,
    };
    summary[`overlay-${name}`] = result;
    await writeJson(`s-02/evidence/overlay-${name}.json`, result);
    expect(result.uncapturedErrors).toEqual([]);
    expect(gridVisible).toBeGreaterThan(200);
    expect(bracketInFrontOfPlane).toBeGreaterThan(1000);
    expect(gridOverBracket).toBe(0);
    expect(maskDifference).toBe(0);
    // Declared before measuring: GTAO from field depth and normals within 0.02 mean, 0.1 at the 99th percentile of the mesh's.
    expect(result.ambientOcclusion.meanAbsoluteDifference).toBeLessThanOrEqual(0.02);
    expect(result.ambientOcclusion.p99).toBeLessThanOrEqual(0.1);
  });
});

it('should record the generated shader: size, field call sites and compile time', async () => {
  const fragment = stage.instrumentation.modules.find(
    (module) =>
      module.code.includes('fn tau_trace') &&
      module.code.includes('nodeUniform') &&
      !module.code.includes('TauFieldPick'),
  );
  expect(fragment).toBeDefined();
  await Promise.all(stage.instrumentation.modules.map(async (module) => module.messages));
  const code = fragment!.code;
  const uncommented = code.replaceAll(/\/\/.*$/gm, '');
  const callSites = (name: string): number =>
    [...uncommented.matchAll(new RegExp(`(?<!fn )\\b${name}\\s*\\(`, 'g'))].length;
  const offset = code.split('\n').findIndex((line) => line.includes('var<private> width'));
  const record = {
    generatedFragmentBytes: code.length,
    moduleBytes: envelope.module.code.length,
    fieldCallSites: callSites('field'),
    materialCallSites: callSites('material'),
    traceCallSites: callSites('tau_trace'),
    moduleLineOffset: offset + 1 - 5,
    fragmentCompileMsSoftware: fragment!.ms,
    allModules: stage.instrumentation.modules.map((module) => ({
      bytes: module.code.length,
      ms: module.ms,
      field: module.code.includes('fn tau_trace'),
    })),
    counts: stage.instrumentation.counts,
  };
  summary['generated'] = record;
  await writeJson('s-02/evidence/generated.json', record);
  await writeText('s-02/evidence/generated-fragment.wgsl', code);
  expect(record.traceCallSites).toBe(1);
  expect(record.fieldCallSites).toBe(2);
  expect(record.materialCallSites).toBe(1);
});
