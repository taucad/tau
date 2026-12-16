/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names (`rim_diameter`, `m_rib_width`) are snake_case. */
/**
 * The owner's surface collapse (2026-12-15): the lampshade's thin walls seen at grazing angles drew no surface. A ray
 * that creeps along a wall by ever smaller sphere-tracing steps ran out of steps and was drawn as a miss, and the frame
 * governor's lower step caps made more of them run out. Each row draws the lampshade through the presenter at every
 * governor rung and compares its hits with a CPU walk of the same field that needs no step cap (Tau Brain
 * `research/field-surface-coverage-by-design.md`, oracle O1): no surface the walk sees is lost, edges included, and
 * every pixel drawn where the walk sees nothing lies near one it sees.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FloatType, Group, NoColorSpace, NoToneMapping, PerspectiveCamera, RenderTarget, Scene, Vector3 } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { fieldStepRungs } from '#graphics/three/materials/field-guards.js';
// Read as text: the spec tsconfig lists no WGSL files.
import lampshadeCode from '#graphics/three/fixtures/field-lampshade.module.wgsl?raw';

// A row of RGBA32F texels must be a multiple of 256 bytes for an unpadded WebGPU readback: 16 texels. Each view is
// drawn at this size and at twice its rows and columns, a pixel footprint half as wide, as a 2x display's is.
const sizes = [
  [192, 144],
  [384, 288],
] as const;

const lampshade = {
  height: 140,
  rim_diameter: 200,
  top_diameter: 90,
  bell: 1.6,
  socket_hole: 40.5,
  plate_thickness: 3,
  vents: 8,
  wall: 2.4,
  skin: 0.8,
  ribs: 24,
  rib_width: 3,
  rib_angle: 60,
  bottom_band: 8,
  top_band: 10,
} as const;
const bounds = { min: [-132, -132, -1], max: [132, 132, 202] } as const;

const lampshadeProgram = (): FieldProgram =>
  createFieldProgram({
    code: lampshadeCode,
    entries: { field: 'm_field' },
    uniforms: Object.entries(lampshade).map(([name, value]) => ({
      name: `m_${name}`,
      type: name === 'vents' || name === 'ribs' ? 'i32' : 'f32',
      pointer: `/${name}`,
      value,
    })),
    bounds: { ...bounds, quality: 'declared' },
    part: { id: 'lampshade', name: 'Lampshade' },
  });

/** WGSL's `round`: halves go to the even neighbour. */
const roundEven = (x: number): number => {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
};

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/** The bell's outer radius at height `z`. */
const profile = (z: number): number =>
  0.5 * lampshade.top_diameter +
  (0.5 * lampshade.rim_diameter - 0.5 * lampshade.top_diameter) *
    (1 - clamp(z / lampshade.height, 0, 1)) ** lampshade.bell;

/** The lattice term of the field: the distance to the nearest rib, or -1 where the diamond does not open. */
const latticeCpu = (rho: number, theta: number, z: number): number => {
  const v = lampshade;
  const tau = 2 * Math.PI;
  const k = v.ribs / (0.5 * v.rim_diameter * Math.tan((v.rib_angle * Math.PI) / 180));
  const g1 = v.ribs * theta + k * (z - v.bottom_band);
  const g2 = v.ribs * theta - k * (z - v.bottom_band);
  const grad = Math.sqrt((v.ribs * v.ribs) / Math.max(rho * rho, 1) + k * k);
  const w1 = g1 - tau * roundEven(g1 / tau);
  const w2 = g2 - tau * roundEven(g2 / tau);
  const zc = v.bottom_band + (Math.PI * (Math.floor(g1 / tau) - Math.floor(g2 / tau))) / k;
  const half = Math.PI / k;
  const isOpen = zc - half >= v.bottom_band && zc + half <= v.height - v.top_band;
  return isOpen ? Math.min(Math.abs(w1), Math.abs(w2)) / grad - 0.5 * v.rib_width : -1;
};

/** The top plate with its socket and vent holes. */
const plateCpu = (rho: number, theta: number, z: number): number => {
  const v = lampshade;
  const s = rho - profile(z);
  const plate = Math.max(
    Math.abs(z - (v.height - 0.5 * v.plate_thickness)) - 0.5 * v.plate_thickness,
    s + 0.5 * v.wall,
    0.5 * v.socket_hole - rho,
  );
  const inner = 0.5 * v.socket_hole + 4;
  const outer = profile(v.height) - v.wall - 5;
  const cell = (2 * Math.PI) / v.vents;
  const a = theta + 0.5 * cell;
  const local = a - cell * roundEven(a / cell);
  const vent =
    clamp(0.5 * (outer - inner), 1, 4) -
    Math.hypot(rho * Math.cos(local) - 0.5 * (inner + outer), rho * Math.sin(local));
  return Math.max(plate, vent);
};

/** CPU port of the lampshade's `field` (module millimetres, Z up), term for term; its pi is `Math.PI`. */
const lampshadeCpu = ([x, y, z]: readonly [number, number, number]): number => {
  const v = lampshade;
  const rho = Math.hypot(x, y);
  const theta = Math.atan2(y, x);
  const s = rho - profile(z);
  let shell = Math.max(Math.abs(s + 0.5 * v.wall) - 0.5 * v.wall, Math.max(-z, z - v.height));
  if (z < 0.5 * v.wall) {
    shell = Math.max(shell, Math.hypot(s + 0.5 * v.wall, z - 0.5 * v.wall) - 0.5 * v.wall);
  }
  const keep = Math.min(latticeCpu(rho, theta, z), Math.abs(s + v.wall - 0.5 * v.skin) - 0.5 * v.skin);
  const body = Math.max(shell, keep);
  const plate = plateCpu(rho, theta, z);
  const h = clamp(0.5 + (0.5 * (plate - body)) / 3, 0, 1);
  const filleted = plate + (body - plate) * h - 3 * h * (1 - h);
  return 0.8 * Math.max(filleted, s, z - v.height, 0.5 * v.socket_hole - rho);
};

type Ray = { origin: readonly number[]; direction: readonly number[] };

/**
 * How deep the lampshade's value goes below 0 on a ray that meets it within the field's own units; a ray that clips a
 * corner by less than this is drawn or not by the last bits of the ray the GPU reconstructs from the proxy box, so it
 * is neither required nor forbidden (0.02 is 0.025 mm of distance, under a twentieth of the finest pixel here).
 */
const clipMargin = 0.02;

/** What the CPU sees along a ray: nothing, a corner clipped by less than {@link clipMargin}, or the solid. */
type Seen = 'none' | 'clip' | 'solid';

/**
 * What a ray (module millimetres) sees of the lampshade: the truth the rows compare against. It walks the bounds in
 * steps of 0.05 mm near the surface and a quarter of the field's value further out, and looks for a sign change, so it
 * needs no step cap and no distance bound.
 */
const seenCpu = ({ origin, direction }: Ray): Seen => {
  let t0 = 0;
  let t1 = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const inverse = 1 / (Math.abs(direction[axis]!) < 1e-20 ? 1e-20 : direction[axis]!);
    const a = (bounds.min[axis]! - origin[axis]!) * inverse;
    const b = (bounds.max[axis]! - origin[axis]!) * inverse;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  let seen: Seen = 'none';
  for (let t = t0; t <= t1; ) {
    const d = lampshadeCpu([0, 1, 2].map((axis) => origin[axis]! + direction[axis]! * t) as [number, number, number]);
    if (d < -clipMargin) {
      return 'solid';
    }
    if (d < 0) {
      seen = 'clip';
    }
    t += Math.max(0.05, 0.25 * Math.abs(d));
  }
  return seen;
};

/** A camera `distance` mm from the lampshade's middle at `elevation` degrees (negative is below), looking at it. */
const createCamera = (elevation: number, distance: number, aspect: number): PerspectiveCamera => {
  const camera = new PerspectiveCamera(45, aspect, 0.01, 10);
  const angle = (elevation * Math.PI) / 180;
  const metres = distance / 1000;
  camera.up.set(0, 0, 1);
  camera.position.set(0, -metres * Math.cos(angle), 0.07 + metres * Math.sin(angle));
  camera.lookAt(0, 0, 0.07);
  camera.updateMatrixWorld(true);
  return camera;
};

/** The CPU's verdict for every pixel centre, top row first; the module sits at the world origin, 1 mm = 0.001 m. */
const expectedHits = (camera: PerspectiveCamera, width: number, height: number): Seen[] => {
  const tan = Math.tan((camera.fov * Math.PI) / 360);
  const origin = camera.getWorldPosition(new Vector3()).multiplyScalar(1000).toArray();
  return Array.from({ length: width * height }, (_, index) => {
    const ndcX = (((index % width) + 0.5) / width) * 2 - 1;
    const ndcY = 1 - ((Math.floor(index / width) + 0.5) / height) * 2;
    const direction = new Vector3(ndcX * tan * camera.aspect, ndcY * tan, -1)
      .normalize()
      .transformDirection(camera.matrixWorld)
      .toArray();
    return seenCpu({ origin, direction });
  });
};

let renderer: WebGPURenderer;
let targets: RenderTarget[];
let scene: Scene;
let presenter: FieldPresenter;
const errors: string[] = [];
// What setup created, released last first: a setup that failed part way still releases what it made.
const owned: Array<Readonly<{ dispose: () => void }>> = [];

beforeAll(async () => {
  renderer = new WebGPURenderer({ alpha: true, antialias: false, samples: 0, reversedDepthBuffer: true });
  owned.push(renderer);
  await renderer.init();
  if (!(renderer.backend instanceof WebGPUBackend)) {
    throw new TypeError('The field presenter needs the native WebGPU backend');
  }
  const device = Reflect.get(renderer.backend, 'device') as EventTarget;
  device.addEventListener('uncapturederror', (event) => {
    errors.push(String(Reflect.get(Reflect.get(event, 'error') as Record<string, unknown>, 'message')));
  });
  renderer.setPixelRatio(1);
  renderer.toneMapping = NoToneMapping;
  renderer.setClearColor(0x00_00_00, 0);
  targets = sizes.map(([width, height]) => {
    const target = new RenderTarget(width, height, { type: FloatType });
    owned.push(target);
    target.texture.colorSpace = NoColorSpace;
    return target;
  });
  scene = new Scene();
  presenter = createFieldPresenter(lampshadeProgram());
  owned.push(presenter);
  // As the viewer places it: inside a group that scales module millimetres to metres.
  const group = new Group();
  group.scale.setScalar(0.001);
  group.add(presenter.mesh);
  scene.add(group);
  group.updateMatrixWorld(true);
  presenter.setModuleToWorld(group.matrixWorld);
});

afterAll(() => {
  // Every recorded resource is released even when an earlier release throws; the failures are reported together.
  const failures: unknown[] = [];
  for (const resource of owned.toReversed()) {
    try {
      resource.dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Releasing the grazing rows failed');
  }
});

/**
 * How far, in pixels (the larger of the column and row offsets), each pixel lies from the nearest one the CPU sees,
 * out to `limit`; a pixel further than that reads `limit + 1`.
 */
const distanceToHits = (
  expected: readonly Seen[],
  { width, height, limit }: Readonly<{ width: number; height: number; limit: number }>,
): Int32Array => {
  const distance = new Int32Array(width * height).fill(limit + 1);
  for (const [index, seen] of expected.entries()) {
    if (seen !== 'none') {
      distance[index] = 0;
    }
  }
  // Grow the hits one ring a pass: a pixel one step from a pixel at k is at most k + 1.
  for (let ring = 1; ring <= limit; ring++) {
    const previous = Int32Array.from(distance);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        if (previous[index]! <= ring) {
          continue;
        }
        const isNear = [-1, 0, 1].some((dy) =>
          [-1, 0, 1].some((dx) => {
            const nx = x + dx;
            const ny = y + dy;
            return nx >= 0 && ny >= 0 && nx < width && ny < height && previous[ny * width + nx]! === ring - 1;
          }),
        );
        if (isNear) {
          distance[index] = ring;
        }
      }
    }
  }
  return distance;
};

describe('the field presenter at grazing angles (the lampshade surface collapse)', () => {
  const truth = new Map<string, Seen[]>();

  // From below, the inner wall by the top plate is nearly vertical and the outer flank above the rim is seen along its
  // length; close from below at 45 degrees both fill the view; from above, the ribs' flanks graze, all of them at 85
  // degrees. A ray that runs out of steps is drawn as surface (owner ruling 2026-12-16), so no rung loses a pixel the
  // CPU sees, edges included (before it, the quarter cap lost 1 to 4 hundredths and each rung was allowed a
  // thousandth).
  const views = [
    ['from below at 50 degrees', -50, 420],
    ['from below at 65 degrees', -65, 420],
    ['from above at 60 degrees', 60, 420],
    ['close from below at 45 degrees', -45, 180],
    ['from above at 85 degrees', 85, 420],
  ] as const;
  // The fringe each rung may add around the surface, in pixels: a ray that runs out of steps beside a wall is drawn
  // where it came closest. O1 allows 2. Measured on these views at both sizes (2026-12-16, SwiftShader): 1 at the full
  // cap and at half of it, 3 at a quarter (close from below, 384x288), where rays are cut off further from the wall
  // they pass; resolution rungs in place of step shares are to bring that rung back to 2.
  const fringe = new Map<number, number>([
    [1, 2],
    [0.5, 2],
    [0.25, 3],
  ]);
  const rows = views.flatMap(([name, elevation, distance]) =>
    sizes.flatMap(([width, height], size) =>
      fieldStepRungs.map((share) => ({
        name,
        resolution: `${String(width)}x${String(height)}`,
        share,
        elevation,
        distance,
        size,
      })),
    ),
  );
  it.each(rows)(
    'should draw every surface the CPU trace sees $name, at $resolution and a step share of $share',
    async ({ share, elevation, distance, size }) => {
      const [width, height] = sizes[size]!;
      const target = targets[size]!;
      const camera = createCamera(elevation, distance, width / height);
      const key = `${String(elevation)} ${String(distance)} ${String(size)}`;
      const expected = truth.get(key) ?? expectedHits(camera, width, height);
      truth.set(key, expected);
      renderer.setSize(width, height, false);
      presenter.setStepShare(share);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      presenter.setStepShare(1);
      const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Float32Array;
      // A missed fragment is masked and keeps the clear alpha of 0; the readback is top row first, as `expected` is.
      const isDrawn = (index: number): boolean => pixels[index * 4 + 3]! > 0.5;
      const limit = fringe.get(share)!;
      const nearest = distanceToHits(expected, { width, height, limit });

      let lost = 0;
      let added = 0;
      let widest = 0;
      let hits = 0;
      // Every pixel counts, silhouettes included: a pixel whose ray meets the solid is drawn, and one drawn where the
      // ray sees nothing lies within the fringe of one that does.
      for (const [index, seen] of expected.entries()) {
        hits += seen === 'solid' ? 1 : 0;
        lost += seen === 'solid' && !isDrawn(index) ? 1 : 0;
        if (seen === 'none' && isDrawn(index)) {
          added++;
          widest = Math.max(widest, nearest[index]!);
        }
      }

      expect(hits).toBeGreaterThan(2000);
      expect(lost).toBe(0);
      // Each pixel drawn where the CPU sees nothing lies within the rung's fringe of one it sees.
      expect(widest).toBeLessThanOrEqual(limit);
      expect(errors).toEqual([]);
    },
  );
});
