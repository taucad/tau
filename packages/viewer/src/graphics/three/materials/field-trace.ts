import type { FieldProgram, FieldUniformType } from '@taucad/field-core';

/** The WGSL type a slot crosses the `tau_trace` call in: a `bool` slot travels as `u32`. */
const argumentType = (type: FieldUniformType): string => (type === 'bool' ? 'u32' : type);

/** The generated host glue of a field program: one code node and the one traced entry (blueprint section 4.4). */
export type FieldTraceSource = Readonly<{
  /** Glue-owned private results, the tap loop, the normal and the hit accessors. Includes `module.code`. */
  glue: string;
  /** `tau_trace`: assigns the slots and the clock, clips the ray to the bounds and the section, and marches. */
  entry: string;
  /** The `tau_trace` parameter names of the slots, in member order. */
  slotParameters: readonly string[];
  /** The `tau_trace` parameter names of each texture and its sampler, in `textures` order. */
  textureParameters: ReadonlyArray<Readonly<{ texture: string; sampler: string }>>;
}>;

/**
 * Generate the presenter's WGSL glue for a field program. Everything here depends only on the inputs of
 * `module.hash` (entries, slot layout, texture names and dimensions, the clock slot's name), so a program with an
 * equal hash reuses the presenter. The field has two call sites, the march loop and the tap loop; the material one.
 *
 * `march` = (hit epsilon, step scale, normal epsilon, section on); `flags.x` turns on the slope-corrected step of
 * `distance.quality: 'unknown'` (contract section 5, rule 4). The result is (t, kind, steps, 0): kind 0 is a miss,
 * 1 the surface, 2 the section cap.
 *
 * @param program - The checked field program.
 * @returns The glue and entry sources and the entry's slot and texture parameter names.
 */
export function createFieldTraceSource(program: FieldProgram): FieldTraceSource {
  const { field, material, gradient } = program.module.entries;
  const slots = program.uniforms.members;
  const textures = program.textures ?? [];
  const textureParameters = textures.map((_, index) => ({
    texture: `tau_texture_${String(index)}`,
    sampler: `tau_sampler_${String(index)}`,
  }));
  const textureDeclarations = textures
    .map(
      (texture, index) =>
        `, ${textureParameters[index]!.texture}: texture_${texture.dimension}<f32>, ${textureParameters[index]!.sampler}: sampler`,
    )
    .join('');
  const textureArguments = textureParameters.map(({ texture, sampler }) => `, ${texture}, ${sampler}`).join('');
  const slotParameters = slots.map((slot) => `tau_slot_${slot.name}`);

  const glue = `
// ---- Tau field presenter glue, generated from the program ----
var<private> tau_hit_normal: vec3f;
var<private> tau_hit_color: vec3f;
var<private> tau_hit_surface: vec2f;
// Four tetrahedral taps as a loop over one call site; the sum is 4 * e * gradient.
fn tau_taps(p: vec3f, e: f32${textureDeclarations}) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let k = vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;
    sum += k * ${field}(p + k * e${textureArguments});
  }
  return sum;
}
fn tau_field_normal(p: vec3f, e: f32${textureDeclarations}) -> vec3f {${
    gradient
      ? `
  let g = ${gradient}(p${textureArguments});
  if (g.w > 0.5 && dot(g.xyz, g.xyz) > 0.0) { return normalize(g.xyz); }`
      : ''
  }
  let n = tau_taps(p, e${textureArguments});
  if (dot(n, n) == 0.0) { return vec3f(0.0, 0.0, 1.0); }
  return normalize(n);
}
// The ray's interval inside the box grown by pad: a ray parallel to a face whose origin lies on that face, or a
// rounding step outside it, stays in the box instead of collapsing the interval.
fn tau_clip_box(ro: vec3f, rd: vec3f, boundsMin: vec3f, boundsMax: vec3f, pad: f32) -> vec2f {
  let grow = vec3f(max(pad, 1.0e-6 * length(boundsMax - boundsMin)));
  let lower = boundsMin - grow;
  let upper = boundsMax + grow;
  let parallel = abs(rd) < vec3f(1.0e-20);
  let safe = select(rd, vec3f(1.0), parallel);
  let a = (lower - ro) / safe;
  let b = (upper - ro) / safe;
  let within = (ro >= lower) & (ro <= upper);
  let lo = select(min(a, b), select(vec3f(3.0e38), vec3f(-3.0e38), within), parallel);
  let hi = select(max(a, b), select(vec3f(-3.0e38), vec3f(3.0e38), within), parallel);
  return vec2f(max(lo.x, max(lo.y, lo.z)), min(hi.x, min(hi.y, hi.z)));
}
fn tau_hit_normal_of(hit: vec4f) -> vec3f { return tau_hit_normal; }
fn tau_hit_color_of(hit: vec4f) -> vec3f { return tau_hit_color; }
fn tau_hit_surface_of(hit: vec4f) -> vec2f { return tau_hit_surface; }
`;

  const assignments = [
    ...slots.map((slot, index) =>
      slot.type === 'bool'
        ? `${slot.name} = ${slotParameters[index]!} != 0u;`
        : `${slot.name} = ${slotParameters[index]!};`,
    ),
    ...(program.time ? [`${program.time.name} = clock;`] : []),
  ];
  const entry = `fn tau_trace(
  ro: vec3f, rd: vec3f, tFar: f32, boundsMin: vec3f, boundsMax: vec3f,
  march: vec4f, flags: vec4f, maxSteps: u32, section: vec4f${program.time ? ', clock: f32' : ''}${slots
    .map((slot, index) => `, ${slotParameters[index]!}: ${argumentType(slot.type)}`)
    .join('')}${textureDeclarations}
) -> vec4f {
  ${assignments.join('\n  ')}
  let span = tau_clip_box(ro, rd, boundsMin, boundsMax, march.x);
  var t0 = max(span.x, 0.0);
  var t1 = min(span.y, tFar);
  var capped = false;
  if (march.w > 0.5) {
    // The kept half-space is dot(section.xyz, p) <= section.w, in module space.
    let side = dot(section.xyz, ro + rd * t0) - section.w;
    let slope = dot(section.xyz, rd);
    let crossing = (section.w - dot(section.xyz, ro)) / select(slope, 1.0e-20, abs(slope) < 1.0e-20);
    if (side > 0.0) {
      if (slope >= 0.0) { return vec4f(t1, 0.0, 0.0, 0.0); }
      t0 = max(t0, crossing);
      capped = true;
    } else if (slope > 0.0) {
      t1 = min(t1, crossing);
    }
  }
  // A missed fragment keeps a finite normal: its helper invocations feed screen-space derivatives of hit neighbours.
  tau_hit_normal = -rd;
  tau_hit_color = vec3f(0.0);
  tau_hit_surface = vec2f(1.0, 0.0);
  var t = t0;
  var kind = 0.0;
  var steps = 0u;
  // A ray that starts inside the solid at the eye marches to where it leaves by |d|: that exit is the surface it
  // sees, as a mesh shows its inner faces. A cut start (capped) instead hits the cap on its first sample.
  var inside = false;
  // A step of a field with no distance bound can pass the surface, and the last step can pass the interval's end.
  // Then the march bisects the bracket [a, b] it stepped over, through the same field call, until the steps run out.
  var t_prev = t0;
  var d_prev = 0.0;
  var at_end = false;
  var refine = 0u;
  var a = 0.0;
  var b = 0.0;
  if (t0 <= t1) {
    for (var i = 0u; i < min(maxSteps, 1024u); i++) {
      let d = ${field}(ro + rd * t${textureArguments});
      steps = i;
      if (refine > 0u) {
        if ((d > 0.0) == (d_prev > 0.0)) { a = t; } else { b = t; }
        refine -= 1u;
        t = select(0.5 * (a + b), b, refine == 0u);
        if (refine == 0u) { kind = 1.0; break; }
        continue;
      }
      if (i == 0u && d < 0.0 && !capped && t0 <= 0.0) { inside = true; }
      let crossed = i > 0u && select((d < -march.x), (d > march.x), inside);
      if (crossed) {
        a = t_prev;
        b = t;
        refine = 12u;
        t = 0.5 * (a + b);
        continue;
      }
      if (inside) {
        if (d > -march.x) { kind = 1.0; break; }
      } else if (d < march.x) { kind = select(1.0, 2.0, capped && i == 0u); break; }
      if (at_end) { break; }
      t_prev = t;
      d_prev = d;
      var slope_step = 1.0;
      if (flags.x > 0.5) {
        slope_step = max(1.0, length(tau_taps(ro + rd * t, march.x${textureArguments})) / (4.0 * march.x));
      }
      t += max(abs(d), select(0.0, march.x, inside)) / slope_step * march.y;
      if (t > t1) {
        t = t1;
        at_end = true;
      }
    }
    // Steps that ran out mid-bracket still found the surface within it.
    if (refine > 0u) {
      t = b;
      kind = 1.0;
    }
  }
  if (kind > 0.5) {
    let p = ro + rd * t;
    if (kind > 1.5) {
      tau_hit_normal = section.xyz;
    } else {
      // The exit's outward normal faces away from the eye; it is shaded as the face it shows.
      tau_hit_normal = tau_field_normal(p, march.z${textureArguments}) * select(1.0, -1.0, inside);
    }
    ${
      material
        ? `let m = ${material}(p${textureArguments});
    tau_hit_color = m.color;
    tau_hit_surface = vec2f(m.roughness, m.metallic);`
        : `tau_hit_color = vec3f(0.6);
    tau_hit_surface = vec2f(0.5, 0.0);`
    }
  }
  return vec4f(t, kind, f32(steps), 0.0);
}`;
  return { glue, entry, slotParameters, textureParameters };
}
