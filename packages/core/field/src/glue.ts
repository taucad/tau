import type { FieldProgram } from '#field-program.js';
import { fieldLimits } from '#field-program.js';

/**
 * The march core: host-side WGSL that calls the module only through `tau_field` and `tau_gradient`, which the glue
 * defines. `tau_march` steps by `field(p) * step_scale`; with `slope_correct` (`distance.quality: 'unknown'`) it
 * divides each step by `max(1, |g|)`, `g` from the tetrahedral taps (contract section 5, rule 4). The field has
 * two textual call sites: the march loop and the tap loop.
 * @public
 */
export const fieldMarchCore = `
// Four tetrahedral taps as a loop over one call site; the sum is 4 * e * gradient.
fn tau_taps(p: vec3f, e: f32) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let k = vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;
    sum += k * tau_field(p + k * e);
  }
  return sum;
}
fn tau_normal(p: vec3f, e: f32) -> vec3f {
  let g = tau_gradient(p);
  if (g.w > 0.5 && dot(g.xyz, g.xyz) > 0.0) { return normalize(g.xyz); }
  let taps = tau_taps(p, e);
  if (dot(taps, taps) == 0.0) { return vec3f(0.0, 0.0, 1.0); }
  return normalize(taps);
}
struct tau_Hit { t: f32, steps: u32, hit: bool }
fn tau_march(origin: vec3f, direction: vec3f, t_min: f32, t_max: f32, max_steps: u32, step_scale: f32, hit_epsilon: f32, slope_correct: bool) -> tau_Hit {
  var t = t_min;
  let steps = min(max_steps, ${String(fieldLimits.maximumSteps)}u);
  for (var i = 0u; i < steps; i++) {
    let p = origin + direction * t;
    let d = tau_field(p);
    if (d < hit_epsilon) { return tau_Hit(t, i, true); }
    var slope = 1.0;
    if (slope_correct) { slope = max(1.0, length(tau_taps(p, hit_epsilon)) / (4.0 * hit_epsilon)); }
    t += d / slope * step_scale;
    if (t > t_max) { break; }
  }
  return tau_Hit(t, steps, false);
}
`;

/** @public */
export type FieldGlueOptions = Readonly<{
  /** Bind group of the slot and view blocks. Default 0. */
  group?: number;
  /** Binding of the slot block; the view block takes `binding + 1`. Default 0. */
  binding?: number;
  /** Bind group of textures and samplers: texture `i` at binding `2i`, its sampler at `2i + 1`. Default 2. */
  textureGroup?: number;
  /**
   * Append the reference entries: a fullscreen vertex stage, a fragment stage that marches and writes colour,
   * normal and depth, and a compute stage that samples the field on a grid into `@group(1) @binding(0)`.
   */
  entries?: boolean;
}>;

const viewBlock = `struct tau_View {
  clip_to_model: mat4x4f,
  eye: vec3f,
  max_steps: u32,
  bounds_min: vec3f,
  step_scale: f32,
  bounds_max: vec3f,
  hit_epsilon: f32,
  time: f32,
  slope_correct: u32,
}`;

const referenceEntries = `
struct tau_VertexOut { @builtin(position) position: vec4f, @location(0) ndc: vec2f }
@vertex fn tau_vertex(@builtin(vertex_index) i: u32) -> tau_VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return tau_VertexOut(vec4f(xy, 0.0, 1.0), xy);
}
struct tau_FragmentOut { @location(0) color: vec4f, @location(1) normal: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn tau_fragment(input: tau_VertexOut) -> tau_FragmentOut {
  tau_bind();
  let far = tau_view.clip_to_model * vec4f(input.ndc, 1.0, 1.0);
  let direction = normalize(far.xyz / far.w - tau_view.eye);
  let inv = 1.0 / direction;
  let a = (tau_view.bounds_min - tau_view.eye) * inv;
  let b = (tau_view.bounds_max - tau_view.eye) * inv;
  let lo = min(a, b);
  let hi = max(a, b);
  let t_min = max(max(lo.x, max(lo.y, lo.z)), 0.0);
  let t_max = min(hi.x, min(hi.y, hi.z));
  if (t_min > t_max) { discard; }
  let hit = tau_march(tau_view.eye, direction, t_min, t_max, tau_view.max_steps, tau_view.step_scale, tau_view.hit_epsilon, tau_view.slope_correct != 0u);
  if (!hit.hit) { discard; }
  let p = tau_view.eye + direction * hit.t;
  let n = tau_normal(p, 2.0 * tau_view.hit_epsilon);
  let surface = tau_material(p);
  let lit = surface.color * (0.25 + 0.75 * max(dot(n, normalize(vec3f(0.4, -0.5, 0.8))), 0.0));
  return tau_FragmentOut(vec4f(lit, 1.0), vec4f(n * 0.5 + 0.5, surface.roughness), 0.5);
}
struct tau_Grid { cells: u32 }
@group(1) @binding(0) var<storage, read_write> tau_samples: array<f32>;
@group(1) @binding(1) var<uniform> tau_grid: tau_Grid;
@compute @workgroup_size(64) fn tau_sample(@builtin(global_invocation_id) id: vec3u) {
  tau_bind();
  let n = max(tau_grid.cells, 2u);
  if (id.x >= n * n * n) { return; }
  let c = vec3f(f32(id.x % n), f32((id.x / n) % n), f32(id.x / (n * n))) / f32(n - 1u);
  tau_samples[id.x] = tau_field(mix(tau_view.bounds_min, tau_view.bounds_max, c));
}
`;

/**
 * Raw-WebGPU glue to append after `module.code` (contract section 5): the slot block (none when there are no
 * slots), the host's view block with the march parameters and the clock, one texture and one sampler binding per
 * texture, `tau_bind()`, `tau_field`, `tau_material` and `tau_gradient` wrappers that pass the textures, and the
 * march core. A Three presenter generates its own entry instead; this text is the reference and the validation
 * glue. Module lines keep their numbers because the glue comes after them.
 * @public
 */
export function createFieldGlue(program: FieldProgram, options: FieldGlueOptions = {}): string {
  const group = options.group ?? 0;
  const binding = options.binding ?? 0;
  const textureGroup = options.textureGroup ?? 2;
  const { members } = program.uniforms;
  const { entries } = program.module;
  const textures = program.textures ?? [];
  const lines: string[] = ['', '// ---- Tau field glue: generated from the manifest, appended after the module ----'];

  if (members.length > 0) {
    lines.push(
      `struct tau_Params { ${members.map((member) => `${member.name}: ${member.type === 'bool' ? 'u32' : member.type}`).join(', ')} }`,
      `@group(${String(group)}) @binding(${String(binding)}) var<uniform> tau_params: tau_Params;`,
    );
  }
  lines.push(viewBlock, `@group(${String(group)}) @binding(${String(binding + 1)}) var<uniform> tau_view: tau_View;`);
  for (const [index, texture] of textures.entries()) {
    lines.push(
      `@group(${String(textureGroup)}) @binding(${String(index * 2)}) var tau_texture_${String(index)}: texture_${texture.dimension}<f32>;`,
      `@group(${String(textureGroup)}) @binding(${String(index * 2 + 1)}) var tau_sampler_${String(index)}: sampler;`,
    );
  }

  const assignments = members.map((member) =>
    member.type === 'bool'
      ? `${member.name} = tau_params.${member.name} != 0u;`
      : `${member.name} = tau_params.${member.name};`,
  );
  if (program.time) {
    assignments.push(`${program.time.name} = tau_view.time;`);
  }
  lines.push(`fn tau_bind() {${assignments.map((line) => `\n  ${line}`).join('')}\n}`);

  const textureArguments = textures
    .map((_, index) => `, tau_texture_${String(index)}, tau_sampler_${String(index)}`)
    .join('');
  lines.push(
    `fn tau_field(p: vec3f) -> f32 { return ${entries.field}(p${textureArguments}); }`,
    'struct tau_Surface { color: vec3f, roughness: f32, metallic: f32 }',
    entries.material
      ? `fn tau_material(p: vec3f) -> tau_Surface { let m = ${entries.material}(p${textureArguments}); return tau_Surface(m.color, m.roughness, m.metallic); }`
      : 'fn tau_material(p: vec3f) -> tau_Surface { return tau_Surface(vec3f(0.8), 0.5, 0.0); }',
    entries.gradient
      ? `fn tau_gradient(p: vec3f) -> vec4f { return ${entries.gradient}(p${textureArguments}); }`
      : 'fn tau_gradient(p: vec3f) -> vec4f { return vec4f(0.0); }',
    fieldMarchCore,
  );
  if (options.entries) {
    lines.push(referenceEntries);
  }
  return lines.join('\n');
}
