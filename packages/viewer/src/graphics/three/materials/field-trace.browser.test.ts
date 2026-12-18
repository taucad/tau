/**
 * `tau_trace` alone, in a compute pass: rays in, (t, kind, steps) out, with no camera, presenter or pixels between.
 * Each row sets up the geometry a review of the grazing fix (T-23) named, where a ray that settles within half a
 * pixel of a surface must still find the surface it meets, not one the field's value only suggests:
 *
 * - a wall thinner than the probe's step, which a probe past it must not turn into a hit where the ray settled;
 * - a removed span that starts at the settled sample, which a probe must not reach across.
 *
 * The rows after them hold the coverage invariant (Tau Brain `research/field-surface-coverage-by-design.md`, I-1 and
 * oracles O4 and O5): a ray that runs out of steps is unresolved, never a miss, so a ray that meets the surface is
 * never background, at any of the governor's step caps, on fixtures whose answer is analytic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFieldProgram, fieldLimits } from '@taucad/field-core';
import { thinShellEar, thinShellEarField } from '@taucad/field-core/testing';
import type { FieldProgram } from '@taucad/field-core';
import { maxSectionPieces } from '#graphics/section-cuts.js';
import { fieldStepRungs } from '#graphics/three/materials/field-guards.js';
import {
  createFieldTraceSource,
  fieldRelaxation,
  fieldSettleSamples,
  fieldTraceKind,
} from '#graphics/three/materials/field-trace.js';

/** The part of a WebGPU device the harness uses; `lib.dom` here predates the WebGPU types. */
type TraceBuffer = Readonly<{
  mapAsync: (mode: number) => Promise<void>;
  getMappedRange: () => ArrayBuffer;
  unmap: () => void;
  destroy: () => void;
}>;
type TraceDevice = Readonly<{
  createShaderModule: (descriptor: { code: string }) => unknown;
  createComputePipeline: (descriptor: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => Readonly<{ getBindGroupLayout: (index: number) => unknown }>;
  createBuffer: (descriptor: { size: number; usage: number }) => TraceBuffer;
  createBindGroup: (descriptor: {
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: TraceBuffer } }>;
  }) => unknown;
  createCommandEncoder: () => Readonly<{
    beginComputePass: () => Readonly<{
      setPipeline: (pipeline: unknown) => void;
      setBindGroup: (index: number, group: unknown) => void;
      dispatchWorkgroups: (count: number) => void;
      end: () => void;
    }>;
    // oxlint-disable-next-line eslint/max-params -- WebGPU's own signature.
    copyBufferToBuffer: (
      from: TraceBuffer,
      fromOffset: number,
      to: TraceBuffer,
      toOffset: number,
      size: number,
    ) => void;
    finish: () => unknown;
  }>;
  queue: Readonly<{
    writeBuffer: (buffer: TraceBuffer, offset: number, data: Float32Array) => void;
    submit: (commands: unknown[]) => void;
  }>;
  pushErrorScope: (filter: 'validation') => void;
  popErrorScope: () => Promise<unknown>;
  destroy: () => void;
}>;

// GPUBufferUsage bits, combined: STORAGE (0x80) with COPY_DST (0x08) or COPY_SRC (0x04); MAP_READ (0x01) with COPY_DST.
const usage = { input: 0x88, output: 0x84, readback: 0x09 } as const;
// GPUMapMode.READ.
const mapRead = 0x01;

/** A ray in module millimetres, the pixel's footprint `cone.x + cone.y * t`, and the section pieces it marches. */
type TraceRay = Readonly<{
  origin: readonly [number, number, number];
  direction: readonly [number, number, number];
  cone: readonly [number, number];
  /** Per piece two half-spaces (normal, constant); a point is removed where it lies above both. */
  section?: ReadonlyArray<
    readonly [readonly [number, number, number, number], readonly [number, number, number, number]]
  >;
}>;

/**
 * What `tau_trace` returned: t, kind (`fieldTraceKind`: 0 a miss, 1 the surface, 2 the section cap, 3 unresolved), the
 * steps it took, and for an unresolved ray whether a sign change placed it (1) or its closest approach did (0).
 */
type TraceResult = Readonly<{ t: number; kind: number; steps: number; placed: number }>;

const hitEpsilon = 0.002;
const bounds = { min: [-200, -200, -200], max: [200, 200, 200] } as const;
const rayFloats = 4 + 4 + 4 + maxSectionPieces * 8;

let device: TraceDevice | undefined;

beforeAll(async () => {
  const gpu = Reflect.get(navigator, 'gpu') as
    | Readonly<{ requestAdapter: () => Promise<Readonly<{ requestDevice: () => Promise<TraceDevice> }> | undefined> }>
    | undefined;
  const adapter = await gpu?.requestAdapter();
  if (!adapter) {
    throw new TypeError('The trace harness needs a WebGPU adapter');
  }
  device = await adapter.requestDevice();
});

afterAll(() => {
  // A setup that found no adapter has no device to release.
  device?.destroy();
});

/** Run `tau_trace` once per ray, through the same generated source the presenter links. */
const trace = async (program: FieldProgram, rays: readonly TraceRay[], maxSteps = 256): Promise<TraceResult[]> => {
  if (device === undefined) {
    throw new TypeError('The trace harness has no device');
  }
  const source = createFieldTraceSource(program);
  const sections = Array.from({ length: maxSectionPieces }, (_, index) => {
    const offset = 12 + index * 8;
    return `r[${String(offset / 4)}u], r[${String(offset / 4 + 1)}u]`;
  }).join(', ');
  const code = `${program.module.code}
${source.glue}
${source.entry}
@group(0) @binding(0) var<storage, read> rays: array<array<vec4f, ${String(rayFloats / 4)}>>;
@group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let r = rays[id.x];
  results[id.x] = tau_trace(
    r[0u].xyz, r[1u].xyz, 1.0e6, 0.0, vec3f(${bounds.min.join(', ')}), vec3f(${bounds.max.join(', ')}),
    vec4f(${String(hitEpsilon)}, 1.0, ${String(hitEpsilon)}, 0.0), vec4f(0.0), ${String(maxSteps)}u, r[2u].xy,
    mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(0.0, 0.0, 0.0, 1.0)),
    r[2u].zw, ${sections}
  );
}`;
  const input = new Float32Array(rays.length * rayFloats);
  for (const [index, ray] of rays.entries()) {
    const base = index * rayFloats;
    input.set(ray.origin, base);
    input.set(ray.direction, base + 4);
    input.set([...ray.cone, ray.section?.length ?? 0, 1e-6], base + 8);
    for (const [piece, [first, second]] of (ray.section ?? []).entries()) {
      input.set(first, base + 12 + piece * 8);
      input.set(second, base + 16 + piece * 8);
    }
  }
  device.pushErrorScope('validation');
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
  });
  const rayBuffer = device.createBuffer({ size: input.byteLength, usage: usage.input });
  const resultBuffer = device.createBuffer({ size: rays.length * 16, usage: usage.output });
  const readBuffer = device.createBuffer({ size: rays.length * 16, usage: usage.readback });
  device.queue.writeBuffer(rayBuffer, 0, input);
  const encoder = device.createCommandEncoder();
  const compute = encoder.beginComputePass();
  compute.setPipeline(pipeline);
  compute.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: rayBuffer } },
        { binding: 1, resource: { buffer: resultBuffer } },
      ],
    }),
  );
  compute.dispatchWorkgroups(rays.length);
  compute.end();
  encoder.copyBufferToBuffer(resultBuffer, 0, readBuffer, 0, rays.length * 16);
  device.queue.submit([encoder.finish()]);
  const error = await device.popErrorScope();
  expect(error).toBeNull();
  await readBuffer.mapAsync(mapRead);
  const output = Float32Array.from(new Float32Array(readBuffer.getMappedRange()));
  readBuffer.unmap();
  for (const buffer of [rayBuffer, resultBuffer, readBuffer]) {
    buffer.destroy();
  }
  return rays.map((_, index) => ({
    t: output[index * 4]!,
    kind: output[index * 4 + 1]!,
    steps: output[index * 4 + 2]!,
    placed: output[index * 4 + 3]!,
  }));
};

const fieldProgram = (body: string): FieldProgram =>
  createFieldProgram({
    code: `fn m_field(p: vec3f) -> f32 { ${body} }`,
    entries: { field: 'm_field' },
    uniforms: [],
    bounds: { min: [...bounds.min], max: [...bounds.max], quality: 'declared' },
    part: { id: 'part', name: 'Part' },
  });

/** A ray from height `height` above the plane z = 0, falling towards +x at slope `slope` (the sine of its angle). */
const grazingRay = (height: number, slope: number): Pick<TraceRay, 'origin' | 'direction'> => ({
  origin: [0, 0, height],
  direction: [Math.sqrt(1 - slope * slope), 0, -slope],
});

/**
 * The samples a bound field's march takes along a grazing ray towards the plane z = `top`, in float64: each step goes
 * the relaxed `fieldRelaxation` safe radii, which never leaves a gap at these slopes. The settled samples are those
 * within half the footprint `halfPixel` whose distance fell; they are counted from the first.
 */
const settledSamples = (
  { height, slope, top }: Readonly<{ height: number; slope: number; top: number }>,
  halfPixel: number,
): number[] => {
  const settled: number[] = [];
  for (let t = 0, previous = Infinity; settled.length < fieldSettleSamples; ) {
    const d = height - t * slope - top;
    if (d < halfPixel && d < previous) {
      settled.push(t);
    }
    previous = d;
    t += fieldRelaxation * d;
  }
  return settled;
};

describe('tau_trace against the probe of a settled ray', () => {
  // Half a pixel of 1.1 mm: a coarse footprint, so the rays settle far from the surface and the probe steps far.
  const cone = [2.2, 0] as const;
  const slopes = [0.05, 0.1, 0.2] as const;
  const heights = [3, 6, 9] as const;

  it('should find the face of a wall thinner than the probe step, not stop where the ray settled', async () => {
    // A wall 0.2 mm thick: the probe, twice the tangent step, lands past it.
    const rays = slopes.flatMap((slope) => heights.map((height) => ({ ...grazingRay(height, slope), cone })));
    const results = await trace(fieldProgram('return abs(p.z) - 0.1;'), rays);

    for (const [index, { kind, t }] of results.entries()) {
      const slope = slopes[Math.floor(index / heights.length)]!;
      const height = heights[index % heights.length]!;
      expect({ slope, height, kind }).toEqual({ slope, height, kind: 1 });
      // The face is where the ray meets z = 0.1; a hit within the hit epsilon of the surface is that far along the ray.
      expect(Math.abs(t - (height - 0.1) / slope)).toBeLessThan((4 * hitEpsilon) / slope);
    }
  });

  it('should enter a removed span that starts at the settled sample, and cap the solid where it leaves', async () => {
    // A slab 4 mm thick under the ray; the span the section removes starts where the ray's eighth settled sample
    // would have been, so the march stops there, and ends 1 mm past the slab's face, where the ray is in the solid.
    const slope = 0.1;
    const height = 6;
    const top = 2;
    const ray = grazingRay(height, slope);
    const settled = settledSamples({ height, slope, top }, 0.5 * cone[0]);
    const start = 0.5 * (settled.at(-2)! + settled.at(-1)!);
    const face = (height - top) / slope;
    const end = face + 1;
    const along = ray.direction[0];
    const section = [
      [
        [1, 0, 0, start * along],
        [-1, 0, 0, -end * along],
      ],
    ] as const;

    const [result] = await trace(fieldProgram('return abs(p.z) - 2.0;'), [{ ...ray, cone, section }]);

    expect(result!.kind).toBe(2);
    expect(Math.abs(result!.t - end)).toBeLessThan(0.01);
  });
});

// ---- Coverage: a ray that runs out of steps is unresolved, never a miss (I-1, oracles O4 and O5) ----

/** The governor's step caps today: the full cap and its rungs' shares of it. */
const stepCaps = fieldStepRungs.map((share) => Math.max(1, Math.round(fieldLimits.defaultSteps * share)));

/** The pixel footprint `cone.y` of a 45 degree perspective view with `rows` rows: the target's, and a 2x display's. */
const footprints = [480, 2880].map((rows) => [rows, (2 * Math.tan(Math.PI / 8)) / rows] as const);

type Vector = readonly [number, number, number];
const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (origin: Vector, direction: Vector, t: number): Vector => [
  origin[0] + direction[0] * t,
  origin[1] + direction[1] * t,
  origin[2] + direction[2] * t,
];
const unit = (v: Vector): Vector => {
  const length = Math.hypot(...v);
  return [v[0] / length, v[1] / length, v[2] / length];
};

/** Where a ray first meets a solid (`t`), where it leaves that piece of it (`leave`), and how deep it goes in. */
type Meeting = Readonly<{ t: number; leave: number; depth: number }>;

/**
 * A fixture whose answer is analytic, in float64: its WGSL field, its exact distance, and where a ray first meets the
 * solid, or nothing. A drawn ray lies in front of the piece it first meets or inside it, never past it.
 */
type Fixture = Readonly<{
  name: string;
  body: string;
  distance: (p: Vector) => number;
  meet: (origin: Vector, direction: Vector) => Meeting | undefined;
  /** A point on the surface and its outward normal, from two numbers in [0, 1). */
  surfaceAt: (u: number, v: number) => readonly [Vector, Vector];
}>;

/** Where a ray meets the ball of `radius` at the origin, where it leaves it, and how deep it passes inside. */
const meetBall = (origin: Vector, direction: Vector, radius: number): Meeting | undefined => {
  const b = dot(origin, direction);
  const closest = dot(origin, origin) - b * b;
  const depth = radius - Math.sqrt(Math.max(closest, 0));
  const half = Math.sqrt(Math.max(radius * radius - closest, 0));
  if (depth <= 0 || -b + half < 0) {
    return undefined;
  }
  return { t: Math.max(-b - half, 0), leave: -b + half, depth };
};

const sphereAt =
  (radius: number) =>
  (u: number, v: number): readonly [Vector, Vector] => {
    const z = 2 * u - 1;
    const ring = Math.sqrt(1 - z * z);
    const n: Vector = [ring * Math.cos(2 * Math.PI * v), ring * Math.sin(2 * Math.PI * v), z];
    return [[n[0] * radius, n[1] * radius, n[2] * radius], n];
  };

const slabHalf = 0.1;
const shellRadius = 50;
const cylinderRadius = 10;
const ballRadius = 10;
const fixtures: readonly Fixture[] = [
  {
    name: 'a 0.2 mm slab',
    body: `return abs(p.z) - ${String(slabHalf)};`,
    distance: (p) => Math.abs(p[2]) - slabHalf,
    meet(origin, direction) {
      // The box bounds the slab; a ray starts outside it and meets the face on its own side.
      const face = origin[2] > 0 ? slabHalf : -slabHalf;
      const t = (face - origin[2]) / direction[2];
      const exit = Math.min(
        ...[0, 1, 2].map((axis) =>
          direction[axis]! === 0
            ? Infinity
            : ((direction[axis]! > 0 ? bounds.max[axis]! : bounds.min[axis]!) - origin[axis]!) / direction[axis]!,
        ),
      );
      if (!(t >= 0) || t > exit) {
        return undefined;
      }
      // Its depth: how far into the slab the ray gets before it leaves the box.
      const leave = Math.min(t + (2 * slabHalf) / Math.abs(direction[2]), exit);
      return { t, leave, depth: Math.min(2 * slabHalf, Math.abs(direction[2]) * (exit - t)) / 2 };
    },
    surfaceAt: (u, v) => [
      [100 * u - 50, 100 * v - 50, slabHalf],
      [0, 0, 1],
    ],
  },
  {
    name: 'a 0.2 mm spherical shell',
    body: `return abs(length(p) - ${shellRadius.toFixed(1)}) - ${String(slabHalf)};`,
    distance: (p) => Math.abs(Math.hypot(...p) - shellRadius) - slabHalf,
    meet(origin, direction) {
      // The wall it meets ends where the ray enters the hollow, or where it leaves the ball if it misses the hollow.
      const outer = meetBall(origin, direction, shellRadius + slabHalf);
      const hollow = meetBall(origin, direction, shellRadius - slabHalf);
      return outer && { t: outer.t, leave: hollow?.t ?? outer.leave, depth: Math.min(outer.depth, slabHalf) };
    },
    surfaceAt: sphereAt(shellRadius + slabHalf),
  },
  {
    name: 'a cylinder',
    body: `return length(p.xy) - ${cylinderRadius.toFixed(1)};`,
    distance: (p) => Math.hypot(p[0], p[1]) - cylinderRadius,
    meet(origin, direction) {
      const flat = Math.hypot(direction[0], direction[1]);
      if (flat < 1e-12) {
        return undefined;
      }
      const d: Vector = [direction[0] / flat, direction[1] / flat, 0];
      const o: Vector = [origin[0], origin[1], 0];
      const hit = meetBall(o, d, cylinderRadius);
      return hit && { t: hit.t / flat, leave: hit.leave / flat, depth: hit.depth };
    },
    surfaceAt(u, v) {
      const n: Vector = [Math.cos(2 * Math.PI * u), Math.sin(2 * Math.PI * u), 0];
      return [[n[0] * cylinderRadius, n[1] * cylinderRadius, 100 * v - 50], n];
    },
  },
  {
    // A valid bound: the value is a hundredth of the distance, so every step is a hundredth of a safe one.
    name: 'a ball whose value understates its distance a hundredfold',
    body: `return 0.01 * (length(p) - ${ballRadius.toFixed(1)});`,
    distance: (p) => Math.hypot(...p) - ballRadius,
    meet: (origin, direction) => meetBall(origin, direction, ballRadius),
    surfaceAt: sphereAt(ballRadius),
  },
];
const fixture = (name: string): Fixture => fixtures.find((each) => each.name.includes(name))!;

/** A seeded generator, so a failure names the same rays on every run (Park and Miller's minimal standard). */
const createRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return (state - 1) / 2_147_483_646;
  };
};

/**
 * Rays at a fixture, half of them grazing: each passes a surface point at up to 3 degrees to its tangent plane and up
 * to 1 mm above or below it, from 100 mm back; the rest come from 150 mm away at points near the surface. Every
 * origin lies outside the solid.
 */
const createRays = (subject: Fixture, count: number, seed: number): Array<Pick<TraceRay, 'origin' | 'direction'>> => {
  const random = createRandom(seed);
  const rays: Array<Pick<TraceRay, 'origin' | 'direction'>> = [];
  while (rays.length < count) {
    const [point, normal] = subject.surfaceAt(random(), random());
    const offset = 2 * random() - 1;
    const target = along(point, normal, offset);
    let direction: Vector;
    let origin: Vector;
    if (rays.length % 2 === 0) {
      const side = unit([random() - 0.5, random() - 0.5, random() - 0.5]);
      const tangent = unit(along(side, normal, -dot(side, normal)));
      direction = unit(along(tangent, normal, -Math.tan((3 * Math.PI * random()) / 180)));
      origin = along(target, direction, -100);
    } else {
      const from = unit([random() - 0.5, random() - 0.5, random() - 0.5]);
      origin = [from[0] * 150, from[1] * 150, from[2] * 150];
      direction = unit(along(target, origin, -1));
    }
    if (subject.distance(origin) > 1) {
      rays.push({ origin, direction });
    }
  }
  return rays;
};

/** The program of a fixture, as the trace harness links it. */
const fixtureProgram = (subject: Fixture): FieldProgram => fieldProgram(subject.body);

/** A ray meets the solid when it goes this far in: f32 cannot tell a shallower one from a near miss. */
const depthMargin = 0.005;

describe('tau_trace coverage: a ray that meets the surface is never background (O4)', () => {
  it.each(stepCaps)(
    'should draw a 0.2 mm slab and a 0.2 mm shell met at 0.5, 1 and 2 degrees, never behind the face, at a cap of %s',
    async (cap) => {
      const angles = [0.5, 1, 2].map((degrees) => (degrees * Math.PI) / 180);
      const failures: unknown[] = [];
      for (const [rows, coneY] of footprints) {
        // The slab's face at the origin; the shell's outer face 150 mm along a ray down +x.
        const slabRays = angles.map((angle) => {
          const direction: Vector = [Math.cos(angle), 0, -Math.sin(angle)];
          return { origin: along([0, 0, slabHalf], direction, -150), direction, cone: [0, coneY] as const };
        });
        const shellRays = angles.map((angle) => ({
          origin: [-150, (shellRadius + slabHalf) * Math.cos(angle), 0] as Vector,
          direction: [1, 0, 0] as Vector,
          cone: [0, coneY] as const,
        }));
        for (const [subject, rays] of [
          [fixture('slab'), slabRays],
          [fixture('shell'), shellRays],
        ] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one program per fixture and cap.
          const results = await trace(fixtureProgram(subject), rays, cap);
          for (const [index, result] of results.entries()) {
            const truth = subject.meet(rays[index]!.origin, rays[index]!.direction)!;
            // Drawn, and never past the wall it meets: a ray placed in front of the face is a fringe, not a hole.
            if (result.kind === fieldTraceKind.miss || result.t > truth.leave) {
              failures.push({ fixture: subject.name, rows, degrees: (angles[index]! * 180) / Math.PI, truth, result });
            }
          }
        }
      }

      expect(failures).toEqual([]);
    },
  );

  it.each(stepCaps)(
    'should draw a cylinder met within 0.01 to 2 pixels of its silhouette, and pass it within 2 pixels, at a cap of %s',
    async (cap) => {
      const subject = fixture('cylinder');
      const failures: unknown[] = [];
      for (const [rows, coneY] of footprints) {
        // A ray down +x passes the axis at y; its pixel at the silhouette, 150 mm along it, is coneY * 150 wide.
        const pixel = coneY * 150;
        const clearances = [0.01, 0.1, 0.5, 1, 2].flatMap((share) => [-share, share]);
        const rays = clearances.map((share) => ({
          origin: [-150, cylinderRadius + share * pixel, 0] as Vector,
          direction: [1, 0, 0] as Vector,
          cone: [0, coneY] as const,
        }));
        // oxlint-disable-next-line no-await-in-loop -- one program per footprint.
        const results = await trace(fixtureProgram(subject), rays, cap);
        for (const [index, result] of results.entries()) {
          const { origin, direction } = rays[index]!;
          const truth = subject.meet(origin, direction);
          const fringe = subject.distance(along(origin, direction, result.t)) / (coneY * result.t);
          const isWrong =
            truth === undefined
              ? // A ray that passes may be drawn where it ran out of steps: within 2 pixels of the surface.
                result.kind !== fieldTraceKind.miss && fringe > 2
              : result.kind === fieldTraceKind.miss || result.t > truth.leave;
          if (isWrong) {
            failures.push({ rows, clearance: clearances[index], truth, fringe, result });
          }
        }
      }

      expect(failures).toEqual([]);
    },
  );

  it.each(stepCaps)(
    'should draw the ball of a field whose value understates its distance a hundredfold, at a cap of %s',
    async (cap) => {
      // Replaces "should not take the closest approach of a field whose value understates its distance as a hit":
      // every step is a hundredth of a safe one, so these rays run out of steps long before the ball, and the ball is
      // drawn (owner ruling 2026-12-16: an unresolved ray is surface, never background).
      const subject = fixture('understates');
      const rays = [0, 3, 6, 9].map((offset) => ({
        origin: [-150, offset, 0] as Vector,
        direction: [1, 0, 0] as Vector,
        cone: [0, footprints[0]![1]] as const,
      }));
      const results = await trace(fixtureProgram(subject), rays, cap);

      for (const [index, result] of results.entries()) {
        const truth = subject.meet(rays[index]!.origin, rays[index]!.direction)!;
        expect({ index, kind: result.kind }).not.toEqual({ index, kind: fieldTraceKind.miss });
        // An unresolved ray is drawn in front of the ball or on it: at its closest approach, or where the sign search
        // finds the ball (its chord at least a 24th of the rest of the ray) and bisects it.
        if (result.kind === fieldTraceKind.unresolved) {
          expect(result.t).toBeLessThanOrEqual(truth.leave);
          expect(result.placed === 0 || Math.abs(result.t - truth.t) < 0.05).toBe(true);
        }
      }
      // At the lowest cap every one of them runs out of steps: it is the unresolved ray, not the march, that draws it.
      if (cap === Math.min(...stepCaps)) {
        expect(results.map(({ kind }) => kind)).toEqual([3, 3, 3, 3]);
      }
    },
  );

  it('should end the search of an unresolved ray where the next removed span starts, not find the solid inside it', async () => {
    // The understated ball sits inside a removed span from x = -20 to 20: past it there is nothing to see, so the
    // ray, which runs out of steps on its way, is drawn at its closest approach in front of the span.
    const span = [-20, 20] as const;
    const ray = {
      origin: [-150, 3, 0] as Vector,
      direction: [1, 0, 0] as Vector,
      cone: [0, footprints[0]![1]] as const,
      section: [
        [
          [1, 0, 0, span[0]],
          [-1, 0, 0, -span[1]],
        ],
      ] as const,
    };
    const [result] = await trace(fixtureProgram(fixture('understates')), [ray], Math.min(...stepCaps));

    expect(result!.kind).toBe(fieldTraceKind.unresolved);
    expect(result!.placed).toBe(0);
    expect(result!.t).toBeLessThanOrEqual(150 + span[0]);
  });
  it('should place an unresolved ray that starts inside a removed span where it leaves the span, not inside it', async () => {
    // The ray starts inside the span x = -120 to -80, which hides the understated ball; its one step leaves the span
    // at x = -80 and the search past it finds nothing. Its closest approach is that exit, never the removed start.
    const ray = {
      origin: [-110, 0, 0] as Vector,
      direction: [1, 0, 0] as Vector,
      cone: [0, footprints[0]![1]] as const,
      section: [
        [
          [1, 0, 0, -120],
          [-1, 0, 0, 80],
        ],
      ] as const,
    };
    const program = fieldProgram('return 0.01 * (length(p - vec3f(-90.0, 0.0, 0.0)) - 1.0);');
    const [result] = await trace(program, [ray], 1);

    expect(result!.kind).toBe(fieldTraceKind.unresolved);
    expect(result!.t).toBeGreaterThanOrEqual(30 - 1e-3);
  });
});

describe('tau_trace coverage property: kind is never a miss when the ray meets the solid (O5)', () => {
  it.each(fixtures.map((each) => each.name))(
    'should draw every random ray that meets %s, at every step cap and footprint',
    async (name) => {
      const subject = fixture(name);
      const rays = createRays(subject, 400, 1 + fixtures.indexOf(subject));
      const failures: unknown[] = [];
      let meeting = 0;
      for (const cap of stepCaps) {
        for (const [rows, coneY] of footprints) {
          // oxlint-disable-next-line no-await-in-loop -- one program per cap.
          const results = await trace(
            fixtureProgram(subject),
            rays.map((ray) => ({ ...ray, cone: [0, coneY] as const })),
            cap,
          );
          for (const [index, result] of results.entries()) {
            const truth = subject.meet(rays[index]!.origin, rays[index]!.direction);
            if (truth === undefined || truth.depth < depthMargin) {
              continue;
            }
            meeting++;
            if (result.kind === fieldTraceKind.miss) {
              failures.push({ cap, rows, ray: rays[index], truth, result });
            }
          }
        }
      }

      // Most rays meet the solid; none of them is background.
      expect(meeting).toBeGreaterThan(stepCaps.length * footprints.length * 100);
      expect(failures).toEqual([]);
    },
  );
});

/*
 * The thin-shell fixture (Tau Brain `research/nanoraster-field-viewer-parity.md`, R6), shared with the image plugin's
 * NanoRaster rows (`field-march.test.ts`) through `@taucad/field-core/testing`. Its distance overestimates inside the
 * scoop, so a step lands past the wall's front face: a march that takes that sample as the hit draws a pixel behind the
 * surface. The reference marches the same field in float64 with a tenth of each step, which no step carries past the
 * 2 mm wall.
 */
describe('tau_trace on the thin-shell ear (R6)', () => {
  const eye: Vector = [-14, -42, 12];
  const columns = 48;
  const rows = 96;
  /** Rays from the eye through a grid on the plane through the origin facing it, 14 by 34 mm. */
  const earRays = (): Array<Pick<TraceRay, 'origin' | 'direction'>> => {
    const forward = unit([-eye[0], -eye[1], -eye[2]]);
    const right = unit([forward[1], -forward[0], 0]);
    const up: Vector = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0],
    ];
    const rays: Array<Pick<TraceRay, 'origin' | 'direction'>> = [];
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const x = ((column + 0.5) / columns - 0.5) * 14;
        const y = (0.5 - (row + 0.5) / rows) * 34;
        const target: Vector = [right[0] * x + up[0] * y, right[1] * x + up[1] * y, right[2] * x + up[2] * y];
        rays.push({ origin: eye, direction: unit([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]) });
      }
    }
    return rays;
  };
  /**
   * Where a ray first enters the ear's solid, marching a tenth of each step in float64, or nothing. A ray that only
   * grazes the surface within the hit epsilon is no reference hit: a renderer may draw it, in front of the solid.
   */
  const referenceHit = (origin: Vector, direction: Vector): number | undefined => {
    const box = thinShellEar.bounds;
    let near = 0;
    let far = Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const a = (box.min[axis]! - origin[axis]!) / direction[axis]!;
      const b = (box.max[axis]! - origin[axis]!) / direction[axis]!;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    for (let t = near; t < far; ) {
      const d = thinShellEarField(along(origin, direction, t));
      if (d <= 0) {
        return t;
      }
      t += Math.max(0.1 * d, 1e-3);
    }
    return undefined;
  };

  it('should draw no pixel behind the depth of a fine reference march', async () => {
    const rays = earRays();
    // The pixel footprint at the ear: 34 mm over 96 rows, 46 mm away.
    const results = await trace(
      createFieldProgram(thinShellEar),
      rays.map((ray) => ({ ...ray, cone: [0, 34 / rows / 46] as const })),
    );
    let covered = 0;
    let missing = 0;
    const behind: unknown[] = [];
    for (const [index, result] of results.entries()) {
      const truth = referenceHit(rays[index]!.origin, rays[index]!.direction);
      if (truth === undefined) {
        continue;
      }
      covered++;
      if (result.kind === fieldTraceKind.miss) {
        missing++;
        continue;
      }
      // The profile's bisections place every hit within 0.004 mm of the reference here (SwiftShader); with none, the
      // midpoint of the crossed step lies up to 0.019 mm deeper, and a sample taken past the wall up to 2 mm.
      if (result.t > truth + 5 * hitEpsilon) {
        behind.push({ index, t: result.t, truth });
      }
    }
    expect(covered).toBeGreaterThan(0.3 * columns * rows);
    expect(behind).toEqual([]);
    // A step that clears the whole wall leaves no sign change to bisect (research Finding 2), a breach of the field's
    // own bound the march profile has not decided; pinned so that more holes, or a march that loses the surface, fail.
    // 20 of the 2,159 covered rays here.
    expect(missing).toBeLessThanOrEqual(24);
  });
});
