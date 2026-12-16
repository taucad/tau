/**
 * `tau_trace` alone, in a compute pass: rays in, (t, kind, steps) out, with no camera, presenter or pixels between.
 * Each row sets up the geometry a review of the grazing fix (T-23) named, where a ray that settles within half a
 * pixel of a surface must still find the surface it meets, not one the field's value only suggests:
 *
 * - a wall thinner than the probe's step, which a probe past it must not turn into a hit where the ray settled;
 * - a field whose value understates its distance (a `bound` field may), whose closest approach is not a coverage test;
 * - a removed span that starts at the settled sample, which a probe must not reach across.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { maxSectionPieces } from '#graphics/section-cuts.js';
import { createFieldTraceSource, fieldRelaxation, fieldSettleSamples } from '#graphics/three/materials/field-trace.js';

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

/** What `tau_trace` returned: t, kind (0 a miss, 1 the surface, 2 the section cap) and the steps it took. */
type TraceResult = Readonly<{ t: number; kind: number; steps: number }>;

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
    r[0u].xyz, r[1u].xyz, 1.0e6, vec3f(${bounds.min.join(', ')}), vec3f(${bounds.max.join(', ')}),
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

  it('should not take the closest approach of a field whose value understates its distance as a hit', async () => {
    // A sphere of 10 mm whose value is a hundredth of its distance, a valid bound: rays pass it 3 to 12 mm away and
    // run out of steps, their values far below half a pixel.
    const misses = [3, 6, 12].map((gap) => ({
      origin: [-150, 10 + gap, 0] as const,
      direction: [1, 0, 0] as const,
      cone,
    }));
    const results = await trace(fieldProgram('return 0.01 * (length(p) - 10.0);'), misses);

    expect(results.map(({ kind }) => kind)).toEqual([0, 0, 0]);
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
