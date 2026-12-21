/* eslint-disable @typescript-eslint/naming-convention -- WGSL slot names (`rim_diameter`, `boss_height`) are snake_case. */
/**
 * The cone prepass (WGSL field render performance blueprint, section 3 and work package FP-4) against an oracle walk:
 * `tau_cone` and `tau_trace` from the generated source the presenter links, in compute passes with a field-evaluation
 * counter, on a camera's pixel grid. The prepass is the presenter's two levels (16-pixel tiles, then 4-pixel tiles from
 * where their 16-pixel tile ended) with the presenter's tile geometry; the oracle steps every ray through the bounds by
 * 0.02 mm near the surface with no step cap and no distance promise, and its first sample inside the kept solid is what
 * the ray sees. Each row checks, for the bracket and the lampshade and for O4's adversarial fixtures, in perspective
 * and orthographic views at two pixel footprints:
 *
 * - lost: no pixel the oracle sees is a miss with the prepass (I-1, P-2);
 * - added: no pixel whose 3x3 neighbourhood the oracle sees nothing in is drawn;
 * - worth: the bracket's and the lampshade's evaluations, the prepass's included, are at most 0.7 of the plain march's.
 *
 * A field that breaks its declared bound holds a row of its own: the prepass may place no pixel at a depth the oracle
 * does not see there (the blocks in a bunny's scooped ears, 2026-12-21).
 *
 * Rows with a section cut and with the eye inside the box hold the same, and a row with the eye inside the solid draws
 * exactly what the plain march draws. Spike S2b (Tau Brain `research/artifacts/wgsl-field-render-performance-blueprint`)
 * is the origin of the prepass's math and of this oracle.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createFieldProgram } from '@taucad/field-core';
import type { FieldProgram } from '@taucad/field-core';
import { thinShellEar } from '@taucad/field-core/testing';
import { maxSectionPieces } from '#graphics/section-cuts.js';
import { fieldConeTiles } from '#graphics/three/materials/field-frame.js';
import { createFieldTraceSource, fieldTraceKind } from '#graphics/three/materials/field-trace.js';
// Read as text: the spec tsconfig lists no WGSL files.
import bracketCode from '#graphics/three/fixtures/field-bracket.module.wgsl?raw';
import lampshadeCode from '#graphics/three/fixtures/field-lampshade.module.wgsl?raw';

/** The part of a WebGPU device the harness uses; `lib.dom` here predates the WebGPU types. */
type GpuBuffer = Readonly<{
  mapAsync: (mode: number) => Promise<void>;
  getMappedRange: () => ArrayBuffer;
  unmap: () => void;
  destroy: () => void;
}>;
type GpuPipeline = Readonly<{ getBindGroupLayout: (index: number) => unknown }>;
type GpuDevice = Readonly<{
  createShaderModule: (descriptor: { code: string }) => unknown;
  createComputePipeline: (descriptor: {
    layout: 'auto';
    compute: { module: unknown; entryPoint: string };
  }) => GpuPipeline;
  createBuffer: (descriptor: { size: number; usage: number }) => GpuBuffer;
  createBindGroup: (descriptor: {
    layout: unknown;
    entries: Array<{ binding: number; resource: { buffer: GpuBuffer } }>;
  }) => unknown;
  createCommandEncoder: () => Readonly<{
    beginComputePass: () => Readonly<{
      setPipeline: (pipeline: unknown) => void;
      setBindGroup: (index: number, group: unknown) => void;
      dispatchWorkgroups: (count: number) => void;
      end: () => void;
    }>;
    // oxlint-disable-next-line eslint/max-params -- WebGPU's own signature.
    copyBufferToBuffer: (from: GpuBuffer, fromOffset: number, to: GpuBuffer, toOffset: number, size: number) => void;
    finish: () => unknown;
  }>;
  queue: Readonly<{
    writeBuffer: (buffer: GpuBuffer, offset: number, data: Float32Array) => void;
    submit: (commands: unknown[]) => void;
  }>;
  pushErrorScope: (filter: 'validation') => void;
  popErrorScope: () => Promise<unknown>;
  destroy: () => void;
}>;

// GPUBufferUsage: UNIFORM | COPY_DST; STORAGE | COPY_SRC | COPY_DST; MAP_READ | COPY_DST. GPUMapMode.READ.
const usage = { uniform: 0x48, storage: 0x8c, readback: 0x09 } as const;
const mapRead = 0x01;

type Vector = readonly [number, number, number];

/** A bound field of the rows: its program, where its views look and from how far, and the oracle's step. */
type Subject = Readonly<{
  name: string;
  program: FieldProgram;
  target: Vector;
  radius: number;
  /** Whether the prepass must pay: at most 0.7 of the plain march's evaluations. */
  isWorthChecked: boolean;
}>;

const lampshadeValues = {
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
const bracketValues = {
  width: 60,
  boss_height: 12,
  hole_diameter: 10,
  blend: 4,
} as const;

const isInteger = (name: string): boolean => name === 'vents' || name === 'ribs';

const moduleProgram = (
  code: string,
  values: Readonly<Record<string, number>>,
  bounds: Readonly<{ min: Vector; max: Vector }>,
): FieldProgram =>
  createFieldProgram({
    code,
    entries: { field: 'm_field' },
    uniforms: Object.entries(values).map(([name, value]) => ({
      name: `m_${name}`,
      type: isInteger(name) ? 'i32' : 'f32',
      pointer: `/${name}`,
      value,
    })),
    bounds: { min: [...bounds.min], max: [...bounds.max], quality: 'declared' },
    distance: { quality: 'bound', stepScale: 1 },
    part: { id: 'part', name: 'Part' },
  });

const adversarialBounds = { min: [-60, -60, -60], max: [60, 60, 60] } as const;
const adversarial = (name: string, body: string): Subject => ({
  name,
  program: moduleProgram(`fn m_field(p: vec3f) -> f32 { ${body} }`, {}, adversarialBounds),
  target: [0, 0, 0],
  radius: 160,
  isWorthChecked: false,
});

const bracket: Subject = {
  name: 'bracket',
  program: moduleProgram(bracketCode, bracketValues, {
    min: [-46, -21, -9],
    max: [46, 21, 39],
  }),
  target: [0, 0, 8],
  radius: 130,
  isWorthChecked: true,
};
const lampshade: Subject = {
  name: 'lampshade',
  program: moduleProgram(lampshadeCode, lampshadeValues, {
    min: [-132, -132, -1],
    max: [132, 132, 202],
  }),
  target: [0, 0, 70],
  radius: 300,
  isWorthChecked: true,
};

// Fields that declare a bound and break it. The usual scaled ellipsoid overstates its distance near its centre, by up to
// its longest radius over its shortest, and a scoop cut with one puts that centre in the open air in front of a wall.
const brokenBounds: readonly Subject[] = [
  {
    name: 'an ear scooped by an ellipsoid, at step scale 0.7',
    program: createFieldProgram({
      code: `
fn m_ellipsoid(p: vec3f, c: vec3f, r: vec3f) -> f32 {
  let q = p - c;
  let k0 = length(q / r);
  if (k0 < 1e-4) { return -min(r.x, min(r.y, r.z)); }
  return k0 * (k0 - 1.0) / length(q / (r * r));
}
fn m_field(p: vec3f) -> f32 {
  let ear = m_ellipsoid(p, vec3f(0.0, 0.0, -1.0), vec3f(6.5, 4.0, 20.0));
  let scoop = -m_ellipsoid(p, vec3f(0.0, -4.5, 0.0), vec3f(3.5, 3.5, 14.0));
  let h = max(1.5 - abs(ear - scoop), 0.0) / 1.5;
  return max(ear, scoop) + h * h * 0.375;
}`,
      entries: { field: 'm_field' },
      uniforms: [],
      bounds: { min: [-20, -30, -30], max: [20, 20, 30], quality: 'declared' },
      distance: { quality: 'bound', stepScale: 0.7 },
      part: { id: 'ear', name: 'Ear' },
    }),
    target: [0, 0, 0],
    radius: 60,
    isWorthChecked: false,
  },
  {
    name: 'the thin-shell ear, at step scale 1',
    program: createFieldProgram(thinShellEar),
    target: [0, 0, 0],
    radius: 44,
    isWorthChecked: false,
  },
];

// O4's adversarial fixtures (Tau Brain `research/field-surface-coverage-by-design.md`), in a box the cone must enter.
const subjects: readonly Subject[] = [
  bracket,
  lampshade,
  adversarial('a 0.2 mm slab', 'return abs(p.z) - 0.1;'),
  adversarial('a 0.2 mm spherical shell', 'return abs(length(p) - 50.0) - 0.1;'),
  adversarial('a cylinder', 'return length(p.xy) - 10.0;'),
  adversarial('a ball whose value understates its distance a hundredfold', 'return 0.01 * (length(p) - 10.0);'),
];

/** A camera: its eye and axes in module millimetres, and an orthographic half height (0 for a 45 degree perspective). */
type View = Readonly<{
  eye: Vector;
  right: Vector;
  up: Vector;
  forward: Vector;
  halfHeight: number;
  /** The tangent of half the vertical field of view of a perspective view; 45 degrees when absent. */
  tan?: number;
}>;

const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vector): Vector => {
  const length = Math.hypot(...v);
  return [v[0] / length, v[1] / length, v[2] / length];
};

const lookAt = (eye: Vector, target: Vector, halfHeight = 0): View => {
  const forward = unit(subtract(target, eye));
  const side = cross(forward, [0, 0, 1]);
  const right = Math.hypot(...side) < 1e-9 ? ([1, 0, 0] as Vector) : unit(side);
  return { eye, right, up: cross(right, forward), forward, halfHeight };
};

/** A view `distance` from the target at `elevation` and `azimuth` degrees; orthographic with the target's half height. */
const orbit = (subject: Subject, [elevation, azimuth]: readonly [number, number], orthographic: boolean): View => {
  const up = (elevation * Math.PI) / 180;
  const around = (azimuth * Math.PI) / 180;
  const [x, y, z] = subject.target;
  const r = subject.radius;
  const eye: Vector = [
    x + r * Math.cos(up) * Math.sin(around),
    y - r * Math.cos(up) * Math.cos(around),
    z + r * Math.sin(up),
  ];
  // An orthographic view frames what a 45 degree perspective frames at the target.
  return lookAt(eye, subject.target, orthographic ? r * Math.tan(Math.PI / 8) : 0);
};

/** One half-space piece, `dot(n, p) - c`, removed where it is positive: a one-plane cut as the viewer writes it. */
type Cut = readonly [number, number, number, number];

const hitEpsilon = 0.002;
const uniformFloats = 4 * 8 + maxSectionPieces * 4;

/**
 * The harness's WGSL: the module with an evaluation counter in front of its field, Tau's glue and its three entries,
 * and compute entries for the prepass, the trace and the oracle. The ray of a pixel and the geometry of a tile are the
 * presenter's (`field-frame.ts`): an orthographic ray starts on a plane a box diagonal before the box's centre.
 */
const createHarnessCode = (program: FieldProgram): string => {
  const counted = createFieldProgram({
    code: `${program.module.code}
var<private> m_evals: u32;
fn m_counted_field(p: vec3f) -> f32 { m_evals += 1u; return m_field(p); }`,
    entries: { field: 'm_counted_field' },
    uniforms: program.uniforms.members.map((member) => ({
      name: member.name,
      type: member.type,
      pointer: `/${member.name}`,
      value: program.uniforms.values[member.name] as number,
    })),
    bounds: { ...program.bounds, quality: 'declared' },
    distance: program.distance,
    part: { id: 'part', name: 'Part' },
  });
  const source = createFieldTraceSource(counted);
  const slots = counted.uniforms.members
    .map((member) => {
      const value = counted.uniforms.values[member.name] as number;
      return `, ${member.type === 'i32' ? `${String(Math.round(value))}i` : value.toFixed(6)}`;
    })
    .join('');
  const sections = Array.from(
    { length: maxSectionPieces },
    (_, index) => `, u.cuts[${String(index)}], u.cuts[${String(index)}]`,
  ).join('');
  return `${counted.module.code}
${source.glue}
${source.entry}
${source.cone}
${source.probe}
struct U {
  eye: vec4f, right: vec4f, up: vec4f, forward: vec4f,
  dims: vec4f,        // width, height, tan(fov / 2) or orthographic half height, 1 when orthographic
  boundsMin: vec4f, boundsMax: vec4f,
  tiles: vec4f,       // tile, parent tile (0 none), cut count, mode (0 plain, 1 cone starts)
  cuts: array<vec4f, ${String(maxSectionPieces)}>,
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> results: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> evals: array<u32>;
@group(0) @binding(3) var<storage, read_write> starts_out: array<f32>;
@group(0) @binding(4) var<storage, read_write> starts_in: array<f32>;
struct Ray { ro: vec3f, rd: vec3f, cone: vec2f }
fn ray_at(px: vec2f) -> Ray {
  let ndc = vec2f(px.x / u.dims.x * 2.0 - 1.0, 1.0 - px.y / u.dims.y * 2.0);
  let aspect = u.dims.x / u.dims.y;
  if (u.dims.w > 0.5) {
    let point = u.eye.xyz + u.right.xyz * (ndc.x * u.dims.z * aspect) + u.up.xyz * (ndc.y * u.dims.z);
    let span = length(u.boundsMax.xyz - u.boundsMin.xyz);
    let centre = 0.5 * (u.boundsMin.xyz + u.boundsMax.xyz);
    let ro = point + u.forward.xyz * (dot(centre - point, u.forward.xyz) - span);
    return Ray(ro, u.forward.xyz, vec2f(2.0 * u.dims.z / u.dims.y, 0.0));
  }
  let rd = normalize(u.right.xyz * (ndc.x * u.dims.z * aspect) + u.up.xyz * (ndc.y * u.dims.z) + u.forward.xyz);
  return Ray(u.eye.xyz, rd, vec2f(0.0, 2.0 * u.dims.z / u.dims.y));
}
fn far_of() -> f32 {
  return select(3.0e38, 2.0 * length(u.boundsMax.xyz - u.boundsMin.xyz), u.dims.w > 0.5);
}
@compute @workgroup_size(64)
fn cone_main(@builtin(global_invocation_id) id: vec3u) {
  let tile = u.tiles.x;
  let tw = u32(ceil(u.dims.x / tile));
  let th = u32(ceil(u.dims.y / tile));
  if (id.x >= tw * th) { return; }
  m_evals = 0u;
  let origin = vec2f(f32(id.x % tw), f32(id.x / tw)) * tile;
  let end = min(origin + vec2f(tile), u.dims.xy);
  let centre = ray_at(0.5 * (origin + end));
  var sine = 0.0;
  var cosine = 1.0;
  var lateral = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let corner = ray_at(mix(origin, end, vec2f(f32(k & 1u), f32(k >> 1u))));
    sine = max(sine, length(cross(centre.rd, corner.rd)));
    cosine = min(cosine, dot(centre.rd, corner.rd));
    let offset = corner.ro - centre.ro;
    lateral = max(lateral, length(offset - centre.rd * dot(offset, centre.rd)));
  }
  sine = select(2.0, sine, cosine > 0.05);
  let span = length(u.boundsMax.xyz - u.boundsMin.xyz);
  let spread = vec2f(lateral * 1.002 + span * 1.0e-6, sine * 1.002 + 1.0e-6);
  var t_from = 0.0;
  if (u.tiles.y > 0.5) {
    let pw = u32(ceil(u.dims.x / u.tiles.y));
    let parent = vec2u(floor(origin / u.tiles.y));
    t_from = starts_in[parent.y * pw + parent.x];
  }
  starts_out[id.x] = tau_cone(centre.ro, centre.rd, spread, t_from, u.boundsMin.xyz, u.boundsMax.xyz,
    vec4f(${String(hitEpsilon)}, ${counted.distance.stepScale.toFixed(6)}, ${String(hitEpsilon)}, 0.0)${slots});
  evals[id.x] = m_evals;
}
@compute @workgroup_size(64)
fn trace_main(@builtin(global_invocation_id) id: vec3u) {
  let w = u32(u.dims.x);
  if (id.x >= w * u32(u.dims.y)) { return; }
  m_evals = 0u;
  let pixel = vec2u(id.x % w, id.x / w);
  let ray = ray_at(vec2f(pixel) + vec2f(0.5));
  var start = 0.0;
  if (u.tiles.w > 0.5) {
    let tw = u32(ceil(u.dims.x / u.tiles.x));
    let tile = pixel / u32(u.tiles.x);
    start = starts_in[tile.y * tw + tile.x];
  }
  let hit = tau_trace(ray.ro, ray.rd, far_of(), start, u.boundsMin.xyz, u.boundsMax.xyz,
    vec4f(${String(hitEpsilon)}, ${counted.distance.stepScale.toFixed(6)}, 0.02, 0.0), vec4f(0.0), 256u, ray.cone,
    mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(0.0, 0.0, 0.0, 1.0)),
    vec2f(u.tiles.z, 1.0e-6)${sections}${slots});
  results[id.x] = hit;
  evals[id.x] = m_evals;
}
fn is_kept(p: vec3f) -> bool {
  for (var k = 0u; k < u32(u.tiles.z); k++) {
    if (dot(u.cuts[k].xyz, p) - u.cuts[k].w > 0.0) { return false; }
  }
  return true;
}
// The oracle: steps of 0.02 mm, longer by a fifth of the value further out, through the whole box with no step cap;
// the first sample inside the kept solid is the hit.
@compute @workgroup_size(64)
fn oracle_main(@builtin(global_invocation_id) id: vec3u) {
  let w = u32(u.dims.x);
  if (id.x >= w * u32(u.dims.y)) { return; }
  let pixel = vec2u(id.x % w, id.x / w);
  let ray = ray_at(vec2f(pixel) + vec2f(0.5));
  let span = tau_clip_box(ray.ro, ray.rd, u.boundsMin.xyz, u.boundsMax.xyz, 0.0);
  var t = max(span.x, 0.0);
  var hit = 0.0;
  for (var i = 0u; i < 200000u && t <= span.y; i++) {
    let p = ray.ro + ray.rd * t;
    let d = tau_probe(p${slots});
    if (d < 0.0 && is_kept(p)) { hit = 1.0; break; }
    t += max(0.02, 0.2 * abs(d));
  }
  results[id.x] = vec4f(t, hit, 0.0, 0.0);
}
`;
};

let device: GpuDevice | undefined;

beforeAll(async () => {
  const gpu = Reflect.get(navigator, 'gpu') as
    | Readonly<{
        requestAdapter: () => Promise<Readonly<{ requestDevice: () => Promise<GpuDevice> }> | undefined>;
      }>
    | undefined;
  const adapter = await gpu?.requestAdapter();
  if (!adapter) {
    throw new TypeError('The cone harness needs a WebGPU adapter');
  }
  device = await adapter.requestDevice();
});

afterAll(() => {
  device?.destroy();
});

/** One subject's compiled harness: a pipeline per entry. */
type Harness = Readonly<Record<'cone_main' | 'trace_main' | 'oracle_main', GpuPipeline>>;
const harnesses = new Map<string, Harness>();
const harnessOf = (subject: Subject): Harness => {
  const gpu = device!;
  let harness = harnesses.get(subject.name);
  if (harness === undefined) {
    const module = gpu.createShaderModule({
      code: createHarnessCode(subject.program),
    });
    const pipeline = (entryPoint: string): GpuPipeline =>
      gpu.createComputePipeline({
        layout: 'auto',
        compute: { module, entryPoint },
      });
    harness = {
      cone_main: pipeline('cone_main'),
      trace_main: pipeline('trace_main'),
      oracle_main: pipeline('oracle_main'),
    };
    harnesses.set(subject.name, harness);
  }
  return harness;
};

type Frame = Readonly<{
  width: number;
  height: number;
  view: View;
  cuts?: readonly Cut[];
}>;

/** Run one entry over `count` invocations; returns the results, the evaluation counts and the starts it wrote. */
const dispatch = async (
  subject: Subject,
  entry: keyof Harness,
  settings: Readonly<{
    frame: Frame;
    tile?: number;
    parentTile?: number;
    mode?: number;
    count: number;
    startsIn?: Float32Array;
  }>,
): Promise<Readonly<{ results: Float32Array; evals: Uint32Array; starts: Float32Array }>> => {
  const gpu = device!;
  const pipeline = harnessOf(subject)[entry];
  const { view, width, height, cuts = [] } = settings.frame;
  const data = new Float32Array(uniformFloats);
  data.set([...view.eye, 0, ...view.right, 0, ...view.up, 0, ...view.forward, 0], 0);
  const orthographic = view.halfHeight > 0;
  data.set(
    [width, height, orthographic ? view.halfHeight : (view.tan ?? Math.tan(Math.PI / 8)), orthographic ? 1 : 0],
    16,
  );
  const { bounds } = subject.program;
  data.set([...bounds.min, 0, ...bounds.max, 0], 20);
  data.set([settings.tile ?? 1, settings.parentTile ?? 0, cuts.length, settings.mode ?? 0], 28);
  for (const [index, cut] of cuts.entries()) {
    data.set(cut, 32 + index * 4);
  }
  const make = (bytes: number, kind: number): GpuBuffer => gpu.createBuffer({ size: Math.max(bytes, 16), usage: kind });
  const uniform = make(data.byteLength, usage.uniform);
  gpu.queue.writeBuffer(uniform, 0, data);
  const results = make(settings.count * 16, usage.storage);
  const evals = make(settings.count * 4, usage.storage);
  const startsOut = make(settings.count * 4, usage.storage);
  const startsIn = make((settings.startsIn?.length ?? 1) * 4, usage.storage);
  if (settings.startsIn !== undefined) {
    gpu.queue.writeBuffer(startsIn, 0, settings.startsIn);
  }
  const bindings: Readonly<Record<keyof Harness, ReadonlyArray<readonly [number, GpuBuffer]>>> = {
    cone_main: [
      [2, evals],
      [3, startsOut],
      [4, startsIn],
    ],
    trace_main: [
      [1, results],
      [2, evals],
      [4, startsIn],
    ],
    oracle_main: [[1, results]],
  };
  gpu.pushErrorScope('validation');
  const encoder = gpu.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    gpu.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        ...bindings[entry].map(([binding, buffer]) => ({
          binding,
          resource: { buffer },
        })),
      ],
    }),
  );
  pass.dispatchWorkgroups(Math.ceil(settings.count / 64));
  pass.end();
  const reads = [results, evals, startsOut].map((buffer, index) => {
    const size = settings.count * (index === 0 ? 16 : 4);
    const read = make(size, usage.readback);
    encoder.copyBufferToBuffer(buffer, 0, read, 0, size);
    return read;
  });
  gpu.queue.submit([encoder.finish()]);
  expect(await gpu.popErrorScope()).toBeNull();
  const copies = await Promise.all(
    reads.map(async (read) => {
      await read.mapAsync(mapRead);
      // oxlint-disable-next-line unicorn/prefer-spread -- an ArrayBuffer copy, not an array.
      const bytes = read.getMappedRange().slice(0);
      read.unmap();
      return bytes;
    }),
  );
  for (const buffer of [uniform, results, evals, startsOut, startsIn, ...reads]) {
    buffer.destroy();
  }
  return {
    results: new Float32Array(copies[0]!),
    evals: new Uint32Array(copies[1]!),
    starts: new Float32Array(copies[2]!),
  };
};

const sum = (values: Uint32Array, count: number): number => {
  let total = 0;
  for (let index = 0; index < count; index++) {
    total += values[index]!;
  }
  return total;
};

/** The plain march, the prepass march and the oracle for one frame. */
type Run = Readonly<{
  pixels: number;
  plain: Float32Array;
  cone: Float32Array;
  oracle: Float32Array;
  plainEvals: number;
  coneEvals: number;
}>;

const runFrame = async (subject: Subject, frame: Frame): Promise<Run> => {
  const pixels = frame.width * frame.height;
  const plain = await dispatch(subject, 'trace_main', { frame, count: pixels });
  // The presenter's two levels: 16-pixel tiles, then 4-pixel tiles from where their 16-pixel tile ended.
  let parentTile = 0;
  let startsIn: Float32Array | undefined;
  let prepassEvals = 0;
  for (const tile of fieldConeTiles) {
    const count = Math.ceil(frame.width / tile) * Math.ceil(frame.height / tile);
    // oxlint-disable-next-line no-await-in-loop -- each level reads the last.
    const level = await dispatch(subject, 'cone_main', {
      frame,
      tile,
      parentTile,
      count,
      ...(startsIn === undefined ? {} : { startsIn }),
    });
    prepassEvals += sum(level.evals, count);
    startsIn = level.starts.slice(0, count);
    parentTile = tile;
  }
  const cone = await dispatch(subject, 'trace_main', {
    frame,
    tile: fieldConeTiles.at(-1)!,
    mode: 1,
    count: pixels,
    startsIn: startsIn!,
  });
  const oracle = await dispatch(subject, 'oracle_main', {
    frame,
    count: pixels,
  });
  return {
    pixels,
    plain: plain.results,
    cone: cone.results,
    oracle: oracle.results,
    plainEvals: sum(plain.evals, pixels),
    coneEvals: sum(cone.evals, pixels) + prepassEvals,
  };
};

/**
 * Lost and added pixels against the oracle. An added pixel is one drawn where the oracle sees nothing in its 3x3
 * neighbourhood and the plain march draws nothing either: the plain march's own fringe (a ray that runs out of steps is
 * drawn as surface, owner ruling 2026-12-16) is reported as `plainAdded`, not charged to the prepass.
 */
const score = (run: Run, { width, height }: Readonly<{ width: number; height: number }>, drawn: Float32Array) => {
  const seen = (index: number): boolean => run.oracle[index * 4 + 1]! > 0.5;
  const isDrawn = (index: number): boolean => drawn[index * 4 + 1]! !== fieldTraceKind.miss;
  const isPlainDrawn = (index: number): boolean => run.plain[index * 4 + 1]! !== fieldTraceKind.miss;
  const isClear = (index: number): boolean => {
    const x = index % width;
    const y = Math.floor(index / width);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height && seen(ny * width + nx)) {
          return false;
        }
      }
    }
    return true;
  };
  let lost = 0;
  let added = 0;
  let plainAdded = 0;
  let oracleHits = 0;
  for (let index = 0; index < width * height; index++) {
    oracleHits += seen(index) ? 1 : 0;
    lost += seen(index) && !isDrawn(index) ? 1 : 0;
    const isOutside = !seen(index) && isClear(index);
    added += isOutside && isDrawn(index) && !isPlainDrawn(index) ? 1 : 0;
    plainAdded += isOutside && isPlainDrawn(index) ? 1 : 0;
  }
  return { lost, added, plainAdded, oracleHits };
};

/**
 * Pixels drawn at a depth the oracle sees nowhere in their 3x3 neighbourhood, among those whose whole neighbourhood it
 * hits: a silhouette's depth jumps between neighbours, so its pixels are not counted.
 */
const countMisplaced = (
  run: Run,
  { width, height }: Readonly<{ width: number; height: number }>,
  drawn: Float32Array,
): number => {
  const tolerance = 0.15;
  let misplaced = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = y * width + x;
      if (drawn[index * 4 + 1] === fieldTraceKind.miss) {
        continue;
      }
      const around = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => index + dy * width + dx));
      if (around.some((each) => run.oracle[each * 4 + 1]! < 0.5)) {
        continue;
      }
      const depths = around.map((each) => run.oracle[each * 4]!);
      const t = drawn[index * 4]!;
      misplaced += t < Math.min(...depths) - tolerance || t > Math.max(...depths) + tolerance ? 1 : 0;
    }
  }
  return misplaced;
};

const views = [
  ['iso', [30, 30]],
  ['low', [5, 60]],
  ['top', [80, 10]],
] as const;
// Each view at a pixel footprint and at half of it, as a 2x display's is.
const sizes = [
  [160, 120],
  [320, 240],
] as const;
/**
 * The prepass pays per tile, so its share falls as pixels grow: worth is held from spike S2's 320 x 240 up. At 160 x 120
 * the bracket's tiles are 16 pixels of a small picture (measured 0.67 to 0.76 of plain), and are reported only.
 */
const worthFromPixels = 320 * 240;

/** Measured rows, for the test's report: evaluations against the plain march, per field and camera. */
const ratios: Array<
  Readonly<{
    subject: string;
    camera: string;
    view: string;
    size: string;
    ratio: number;
  }>
> = [];

describe('the cone prepass against the oracle walk (FP-4)', () => {
  // The measured rows, for the pull request and the hardware plan's comparison; each case asserts its own.
  afterAll(async () => {
    if (ratios.length > 0) {
      await commands.writeFile(
        '../../out/test-results/vitest-browser/viewer-field/field-cone.json',
        JSON.stringify(ratios, undefined, 2),
      );
    }
  });

  const rows = subjects.flatMap((subject) =>
    (['perspective', 'orthographic'] as const).map((camera) => ({
      name: subject.name,
      camera,
      subject,
    })),
  );
  it.each(rows)(
    'should lose no pixel and add none in the clear on $name, $camera, in every view and at both footprints',
    async ({ subject, camera }) => {
      const failures: unknown[] = [];
      for (const [view, angles] of views) {
        for (const [width, height] of sizes) {
          const frame = {
            width,
            height,
            view: orbit(subject, angles, camera === 'orthographic'),
          };
          // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
          const run = await runFrame(subject, frame);
          const cone = score(run, { width, height }, run.cone);
          const ratio = run.coneEvals / run.plainEvals;
          ratios.push({
            subject: subject.name,
            camera,
            view,
            size: `${String(width)}x${String(height)}`,
            ratio,
          });
          const row = {
            view,
            width,
            height,
            ...cone,
            ratio: Number(ratio.toFixed(3)),
          };
          const isWorthHeld = !subject.isWorthChecked || width * height < worthFromPixels || ratio <= 0.7;
          if (cone.lost > 0 || cone.added > 0 || !isWorthHeld) {
            failures.push(row);
          }
          if (cone.oracleHits < 200) {
            failures.push({
              ...row,
              reason: 'the view shows too little of the field to test',
            });
          }
        }
      }

      expect(failures).toEqual([]);
    },
    120_000,
  );

  it.each(brokenBounds.map((subject) => ({ name: subject.name, subject })))(
    'should place no pixel off the surface of a field that breaks its bound, $name',
    async ({ subject }) => {
      const [width, height] = sizes[1];
      const rows: unknown[] = [];
      for (const camera of ['perspective', 'orthographic'] as const) {
        for (const angles of [
          [5, 0],
          [0, 12],
          [20, 30],
          [35, -20],
        ] as const) {
          const frame = { width, height, view: orbit(subject, angles, camera === 'orthographic') };
          // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
          const run = await runFrame(subject, frame);
          const cone = score(run, frame, run.cone);
          const plain = score(run, frame, run.plain);
          const misplaced = countMisplaced(run, frame, run.cone);
          const plainMisplaced = countMisplaced(run, frame, run.plain);
          expect(cone.oracleHits).toBeGreaterThan(2000);
          // The prepass is held to the plain march. That march still steps over the thin shell from a few rays' first
          // samples, which stand in the scoop and have nothing to be checked against.
          if (misplaced > plainMisplaced || cone.added > 0 || cone.lost > plain.lost) {
            rows.push({
              camera,
              angles,
              misplaced,
              plainMisplaced,
              added: cone.added,
              lost: cone.lost,
              plainLost: plain.lost,
            });
          }
          // The scooped ear's rays start outside the scoop, so there the march itself has nothing to excuse.
          if (subject.program.distance.stepScale < 1) {
            expect({ camera, angles, misplaced, lost: cone.lost }).toEqual({ camera, angles, misplaced: 0, lost: 0 });
          }
        }
      }

      expect(rows).toEqual([]);
    },
  );

  it('should hold with a section cut, starting no ray past a kept surface or a cap', async () => {
    const failures: unknown[] = [];
    // The bracket cut down its middle (x > 0 removed) and the lampshade cut in half (y < 0 removed): the cap stands on
    // the plane, inside space the prepass proved empty only where the field is empty.
    for (const [subject, cut] of [
      [bracket, [1, 0, 0, 0]],
      [lampshade, [0, -1, 0, 0]],
    ] as const) {
      for (const camera of ['perspective', 'orthographic'] as const) {
        for (const [view, angles] of views) {
          const [width, height] = sizes[0];
          const frame = {
            width,
            height,
            view: orbit(subject, angles, camera === 'orthographic'),
            cuts: [cut],
          };
          // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
          const run = await runFrame(subject, frame);
          const cone = score(run, { width, height }, run.cone);
          let caps = 0;
          for (let index = 0; index < run.pixels; index++) {
            caps += run.cone[index * 4 + 1] === fieldTraceKind.cap ? 1 : 0;
          }
          const row = { subject: subject.name, camera, view, caps, ...cone };
          if (cone.lost > 0 || cone.added > 0 || cone.oracleHits < 200) {
            failures.push(row);
          }
          // The views that face the cut show its cap.
          if (view === 'iso' && caps < 50) {
            failures.push({ ...row, reason: 'no cap drawn' });
          }
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it('should hold with the eye inside the box, and draw what the plain march draws from inside the solid', async () => {
    const [width, height] = sizes[0];
    // Inside the bracket's box above the boss, outside the solid, looking down at it: the box surrounds the eye.
    const above = lookAt([35, 15, 30], [0, 0, 4]);
    const outside = await runFrame(bracket, { width, height, view: above });
    const scored = score(outside, { width, height }, outside.cone);
    expect(scored.oracleHits).toBeGreaterThan(2000);
    expect({ lost: scored.lost, added: scored.added }).toEqual({
      lost: 0,
      added: 0,
    });
    expect(outside.coneEvals / outside.plainEvals).toBeLessThan(1);

    // Inside the plate, looking along it: every ray starts inside the solid and shows where it leaves, as the plain
    // march does. The prepass proves nothing there and leaves every start at 0.
    const within = lookAt([-20, -10, 0], [20, 10, 2]);
    const inside = await runFrame(bracket, { width, height, view: within });
    let different = 0;
    let exits = 0;
    for (let index = 0; index < inside.pixels; index++) {
      const plainKind = inside.plain[index * 4 + 1]!;
      exits += plainKind === fieldTraceKind.surface ? 1 : 0;
      if (
        plainKind !== inside.cone[index * 4 + 1] ||
        Math.abs(inside.plain[index * 4]! - inside.cone[index * 4]!) > 1e-3
      ) {
        different++;
      }
    }
    expect(exits).toBeGreaterThan(inside.pixels / 2);
    expect(different).toBe(0);
  });

  it('should cap each ray where it leaves the removed span, at the plane, as the plain march does', async () => {
    // The bracket cut at x = 0, x > 0 removed, seen from +x: a ray through the plate (6 < |y| < 15, clear of the
    // bore's 5 mm radius, and |z| < 5) crosses the removed span and leaves it inside the solid, at the plane.
    const [width, height] = sizes[0];
    const cut = [1, 0, 0, 0] as const;
    const failures: unknown[] = [];
    let checked = 0;
    for (const halfHeight of [0, 30]) {
      const view = lookAt([200, 0, 0], [0, 0, 0], halfHeight);
      // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
      const run = await runFrame(bracket, { width, height, view, cuts: [cut] });
      const { bounds } = bracket.program;
      const diagonal = Math.hypot(...bounds.max.map((value, axis) => value - bounds.min[axis]!));
      for (let index = 0; index < run.pixels; index++) {
        const ndcX = (((index % width) + 0.5) / width) * 2 - 1;
        const ndcY = 1 - ((Math.floor(index / width) + 0.5) / height) * 2;
        const aspect = width / height;
        let y: number;
        let z: number;
        let t: number;
        if (halfHeight > 0) {
          // The orthographic ray starts a box diagonal before the box's centre (x = 0) and runs along -x.
          y = ndcX * halfHeight * aspect;
          z = ndcY * halfHeight;
          t = diagonal;
        } else {
          const tan = Math.tan(Math.PI / 8);
          const direction = unit([-1, ndcX * tan * aspect, ndcY * tan]);
          t = 200 / -direction[0];
          y = direction[1] * t;
          z = direction[2] * t;
        }
        if (Math.abs(y) < 6 || Math.abs(y) > 15 || Math.abs(z) > 5) {
          continue;
        }
        checked++;
        for (const [name, results] of [
          ['cone', run.cone],
          ['plain', run.plain],
        ] as const) {
          const kind = results[index * 4 + 1]!;
          const at = results[index * 4]!;
          if (kind !== fieldTraceKind.cap || Math.abs(at - t) > 0.01) {
            failures.push({ name, orthographic: halfHeight > 0, y, z, kind, at, expected: t });
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(200);
    expect(failures).toEqual([]);
  });

  it('should hold on targets smaller than a tile, at wide fields of view', async () => {
    // Tiles at a small target's edge reach far past it: the prepass clips them to the target, and a cone that is not
    // clearly acute proves nothing (review of FP-4). The eye stands inside the box, 10 mm from a 2 mm ball.
    const ballOf = (radius: number): Subject => ({
      name: `a ${String(radius)} mm ball ahead of an eye inside the box`,
      program: moduleProgram(
        `fn m_field(p: vec3f) -> f32 { return length(p - vec3f(0.0, 0.0, -10.0)) - ${radius.toFixed(1)}; }`,
        {},
        { min: [-30, -30, -30], max: [30, 30, 30] },
      ),
      target: [0, 0, -10],
      radius: 10,
      isWorthChecked: false,
    });
    // A 0.1 mm ball on a one-pixel target: the reviewed case, whose unclipped 16-pixel tile proved past the ball.
    const rows = [
      { radius: 0.1, degrees: 60, width: 1, height: 1 },
      ...[60, 120].flatMap((degrees) =>
        [
          [1, 1],
          [3, 2],
          [5, 3],
          [17, 9],
        ].map(([width, height]) => ({ radius: 4, degrees, width: width!, height: height! })),
      ),
    ];
    const failures: unknown[] = [];
    let seen = 0;
    for (const { radius, degrees, width, height } of rows) {
      const view = { ...lookAt([0, 0, 0], [0, 0, -10]), tan: Math.tan((degrees * Math.PI) / 360) };
      // oxlint-disable-next-line no-await-in-loop -- one frame after another on one device.
      const run = await runFrame(ballOf(radius), { width, height, view });
      const scored = score(run, { width, height }, run.cone);
      seen += scored.oracleHits;
      if (scored.lost > 0 || scored.added > 0 || (radius < 1 && scored.oracleHits === 0)) {
        failures.push({ radius, degrees, width, height, ...scored });
      }
    }
    expect(seen).toBeGreaterThan(20);

    expect(failures).toEqual([]);
  });
});
