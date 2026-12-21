import { fieldMarchProfile } from '@taucad/field-core';
import type { FieldProgram, FieldUniformType } from '@taucad/field-core';
import { maxSectionPieces } from '#graphics/section-cuts.js';

/** The WGSL type a slot crosses the `tau_trace` call in: a `bool` slot travels as `u32`. */
const argumentType = (type: FieldUniformType): string => (type === 'bool' ? 'u32' : type);

/** The generated host glue of a field program: one code node and the one traced entry (blueprint section 4.4). */
export type FieldTraceSource = Readonly<{
  /** Glue-owned private results, the tap loop, the normal and the hit accessors. Includes `module.code`. */
  glue: string;
  /** `tau_trace`: assigns the slots and the clock, clips the ray to the bounds and the section, and marches. */
  entry: string;
  /**
   * `tau_probe`: assigns the slots and the clock and returns the field at one module point, for the section cap drawn
   * in the overlay phase (one field evaluation per cap pixel, no march).
   */
  probe: string;
  /**
   * `tau_cone`: the cone prepass of a field that bounds its distance (field render performance blueprint, section 3).
   * It assigns the slots and the clock and returns, for one tile's centre ray, the parameter up to which no ray of the
   * tile meets the surface, or `3e38` when no ray of the tile can meet the bounds at all.
   */
  cone: string;
  /** The `tau_trace` parameter names of the slots, in member order. */
  slotParameters: readonly string[];
  /** The `tau_trace` parameter names of each texture and its sampler, in `textures` order. */
  textureParameters: ReadonlyArray<Readonly<{ texture: string; sampler: string }>>;
  /** The `tau_trace` parameter names of each section piece's two half-spaces, in piece order. */
  sectionParameters: ReadonlyArray<Readonly<{ first: string; second: string }>>;
}>;

/** How many samples in a row a ray within half a pixel of the surface must close in before it probes ahead. @public */
export const fieldSettleSamples = 8;

/** The over-relaxed step of a field that bounds its distance, in safe radii (Keinert et al. 2014). @public */
export const fieldRelaxation = fieldMarchProfile.march.relaxation;

/**
 * The uniform samples a ray that ran out of steps takes over the rest of its visible interval, looking for a sign
 * change. @public
 */
export const fieldSearchSamples = 24;

/** The bisections that place a sign change found by the march or by the search of an unresolved ray. @public */
export const fieldBisections = fieldMarchProfile.march.bisections;

/**
 * The share of its safe radius a ray or a tile steps by once its field has broken its distance bound: a safe radius that
 * grew by more than the distance from the last sample. A true distance never does that; a scaled `ellipsoid()`
 * does near its centre, where it overstates the distance several times over. @public
 */
export const fieldBrokenBoundShare = 0.5;

/** The most samples the cone prepass takes along one tile's centre ray. @public */
export const fieldConeSamples = 48;

/**
 * The kinds `tau_trace` returns in its result's `y`: a proven miss, the surface, the section cap, and a ray that ran
 * out of steps. An unresolved ray has proved nothing about the rest of its path, so it is drawn, picked and
 * depth-written as surface, never as background (owner ruling, 2026-12-16). @public
 */
export const fieldTraceKind = { miss: 0, surface: 1, cap: 2, unresolved: 3 } as const;

const sectionParameters = Array.from({ length: maxSectionPieces }, (_, index) => ({
  first: `tau_section_first_${String(index)}`,
  second: `tau_section_second_${String(index)}`,
}));

/**
 * Generate the presenter's WGSL glue for a field program. Everything here depends only on the inputs of
 * `module.hash` (entries, slot layout, texture names and dimensions, the clock slot's name), so a program with an
 * equal hash reuses the presenter. The field has two call sites, the march loop and the tap loop; the material one.
 *
 * `tStart` is where the march may begin along the ray, proved empty by the cone prepass ({@link FieldTraceSource.cone});
 * 0 for none. The march starts at the larger of it and the ray's entry into the bounds, so a start past the interval's
 * end is a proven miss.
 *
 * `march` = (hit epsilon, step scale, normal epsilon, unused); `flags.x` turns on the slope-corrected step of
 * `distance.quality: 'unknown'` (contract section 5, rule 4). `cone` is the pixel's footprint in module units at
 * ray distance `t`, `cone.x + cone.y * t`. The result is (t, kind, steps, placed), kind as {@link fieldTraceKind}:
 * 0 a proven miss, 1 the surface, 2 the section cap, 3 an unresolved ray drawn as surface; `placed` is 1 when an
 * unresolved ray was placed by a sign change and 0 when it was placed at its closest approach.
 *
 * A sample within `hitEpsilon` of the surface is a hit. A grazing ray creeps towards a thin shell or a wall it runs
 * along by ever smaller steps and would otherwise run out of steps, which drew no surface (the frame governor's lower
 * step caps made that worse): one within half a pixel whose distance fell for {@link fieldSettleSamples} samples in a
 * row probes ahead where the tangent plane of its last two samples meets it, twice as far, and bisects the surface
 * when the probe lands inside the solid; otherwise it marches on. A field that bounds its distance steps
 * {@link fieldRelaxation} times the safe radius while the safe spheres overlap, and goes back to the safe step when
 * they do not.
 *
 * A field may break the bound it declares, as agent-written ones do. The march checks each safe radius against the last:
 * one that grew by more than the distance between the two samples is held to that growth, and the ray stops relaxing and
 * steps {@link fieldBrokenBoundShare} of its radius from there on. A field that keeps its bound never pays for the check.
 * `tStart` rests on the same bound, so a ray whose first sample there is not outside the solid starts again where it
 * enters the bounds.
 *
 * Only a ray that leaves its interval by safe steps is a miss. A ray that runs out of steps has proved only that the
 * surface is not behind it, so it is unresolved, and an unresolved ray is never background: it samples the rest of its
 * visible interval, up to the interval's end or the next removed section span, {@link fieldSearchSamples} times
 * evenly, bisects the first sign change it finds, and otherwise takes its closest approach (its march sample with the
 * least value per pixel footprint, which lies in the space the march proved empty). The search reuses the march's
 * field call, so the field keeps two call sites.
 *
 * The section is the viewer's own clip (`section-clip.ts`): `section` = (pieces in use, epsilon in render units), and
 * per piece two half-spaces `(normal, constant)` in the render frame, a point removed where it is above both by more
 * than epsilon. The entry carries them into module space through `toWorld`, cuts each piece's removed span out of the
 * ray, and marches what is kept; a sample where the ray leaves a removed span inside the solid is the cap.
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
// The section's removed spans along the ray, in t, and the module-space face each one is left through.
var<private> tau_cut_lo: array<f32, ${maxSectionPieces}>;
var<private> tau_cut_hi: array<f32, ${maxSectionPieces}>;
var<private> tau_cut_normal: array<vec3f, ${maxSectionPieces}>;
var<private> tau_cut_count: u32;
var<private> tau_cut_face: vec3f;
// Where h0 + h1 t > eps along the ray.
fn tau_half_span(h0: f32, h1: f32, eps: f32) -> vec2f {
  if (h1 > 1.0e-20) { return vec2f((eps - h0) / h1, 3.0e38); }
  if (h1 < -1.0e-20) { return vec2f(-3.0e38, (eps - h0) / h1); }
  return select(vec2f(3.0e38, -3.0e38), vec2f(-3.0e38, 3.0e38), h0 > eps);
}
// One piece, its half-spaces a and b in module space as dot(h.xyz, p) + h.w, in render units.
fn tau_add_cut(ro: vec3f, rd: vec3f, a: vec4f, b: vec4f, eps: f32) {
  let sa = tau_half_span(dot(a.xyz, ro) + a.w, dot(a.xyz, rd), eps);
  let sb = tau_half_span(dot(b.xyz, ro) + b.w, dot(b.xyz, rd), eps);
  let lo = max(sa.x, sb.x);
  let hi = min(sa.y, sb.y);
  if (lo < hi) {
    tau_cut_lo[tau_cut_count] = lo;
    tau_cut_hi[tau_cut_count] = hi;
    // The ray leaves through the half-space whose span ends first; its normal points into the removed side.
    tau_cut_normal[tau_cut_count] = normalize(select(b.xyz, a.xyz, sa.y <= sb.y));
    tau_cut_count += 1u;
  }
}
// t moved past every removed span that holds it; tau_cut_face is the face it left through. A span starting exactly
// where the ray left another holds it too: two pieces that share a face remove the face between them. With entering,
// a span starting exactly at t holds it as well: the march sampled that start and goes on through the span.
fn tau_leave_cuts(t: f32, entering: bool) -> f32 {
  var s = t;
  var left = entering;
  for (var sweep = 0u; sweep < ${maxSectionPieces}u; sweep++) {
    var moved = false;
    for (var k = 0u; k < tau_cut_count; k++) {
      if ((s > tau_cut_lo[k] || (left && s >= tau_cut_lo[k])) && s < tau_cut_hi[k]) {
        s = tau_cut_hi[k];
        tau_cut_face = tau_cut_normal[k];
        moved = true;
        left = true;
      }
    }
    if (!moved) { break; }
  }
  return s;
}
// The first removed span that starts after t.
fn tau_next_cut(t: f32) -> f32 {
  var s = 3.0e38;
  for (var k = 0u; k < tau_cut_count; k++) {
    if (tau_cut_lo[k] > t) { s = min(s, tau_cut_lo[k]); }
  }
  return s;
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
  ro: vec3f, rd: vec3f, tFar: f32, tStart: f32, boundsMin: vec3f, boundsMax: vec3f,
  march: vec4f, flags: vec4f, maxSteps: u32, cone: vec2f, toWorld: mat4x4f, section: vec2f${sectionParameters
    .map(({ first, second }) => `, ${first}: vec4f, ${second}: vec4f`)
    .join('')}${program.time ? ', clock: f32' : ''}${slots
    .map((slot, index) => `, ${slotParameters[index]!}: ${argumentType(slot.type)}`)
    .join('')}${textureDeclarations}
) -> vec4f {
  ${assignments.join('\n  ')}
  let span = tau_clip_box(ro, rd, boundsMin, boundsMax, march.x);
  // The cone prepass proved [0, tStart] empty for every ray of this pixel's tile: no surface and no solid, so no cap.
  let t0 = max(max(span.x, 0.0), tStart);
  let t1 = min(span.y, tFar);
  // A render-frame half-space dot(n, x) - c becomes dot(transpose(toWorld) * (n, -c), (p, 1)) on module points.
  let toModule = transpose(toWorld);
  var firsts = array<vec4f, ${maxSectionPieces}>(${sectionParameters.map(({ first }) => first).join(', ')});
  var seconds = array<vec4f, ${maxSectionPieces}>(${sectionParameters.map(({ second }) => second).join(', ')});
  tau_cut_count = 0u;
  tau_cut_face = -rd;
  for (var k = 0u; k < min(u32(section.x), ${maxSectionPieces}u); k++) {
    tau_add_cut(
      ro,
      rd,
      toModule * vec4f(firsts[k].xyz, -firsts[k].w),
      toModule * vec4f(seconds[k].xyz, -seconds[k].w),
      section.y,
    );
  }
  // A missed fragment keeps a finite normal: its helper invocations feed screen-space derivatives of hit neighbours.
  tau_hit_normal = -rd;
  tau_hit_color = vec3f(0.0);
  tau_hit_surface = vec2f(1.0, 0.0);
  var t = t0;
  var kind = 0.0;
  var placed = 0.0;
  var steps = 0u;
  // A ray that starts inside the solid at the eye marches to where it leaves by |d|: that exit is the surface it
  // sees, as a mesh shows its inner faces. A start inside a removed span instead hits the cap where it leaves the span.
  var inside = false;
  // A step of a field with no distance bound can pass the surface, and the last step can pass the interval's end.
  // Then the march bisects the bracket [a, b] it stepped over, through the same field call, until the steps run out.
  var t_prev = t0;
  var d_prev = 0.0;
  var at_end = false;
  var refine = 0u;
  var a = 0.0;
  var b = 0.0;
  // A step that stopped at the start of a removed span: after its sample there, the march goes to where the ray
  // leaves the span, never past it by a field step, so a bracket the march bisects never holds removed space.
  var on_start = false;
  var entering = false;
  // Over-relaxation (Keinert et al. 2014) for a field that bounds its distance: a step goes ${String(fieldRelaxation)} times the safe
  // radius while the safe spheres at its two ends overlap. When they do not, something may lie in the gap: the march
  // goes back to the safe step and relaxes no more. A field with no bound never relaxes.
  var omega = select(${fieldRelaxation.toFixed(2)}, 1.0, flags.x > 0.5);
  var r_prev = 0.0;
  var relaxed = false;
  // The last safe radius and where it was sampled: a radius that grows faster than the ray travels breaks the bound.
  var r_held = 3.0e37;
  var t_held = t0;
  var share = 1.0;
  // The pixel's cone, footprint cone.x + cone.y * t in module units: a sample nearer the surface than half the
  // footprint whose distance kept falling for ${String(fieldSettleSamples)} samples has settled. A grazing ray creeps towards the
  // surface by ever smaller steps, and would run out of them first; a ray that passes an edge rises again and marches
  // on.
  var settle = 0u;
  var d_settle = 3.0e38;
  var close_ratio = 3.0e38;
  var close_t = t0;
  var ended = false;
  // A settled ray probes where the tangent plane of its last two samples meets it, twice as far: a probe inside the
  // solid brackets the surface, which the march bisects to the hit epsilon; one still outside proves nothing, and the
  // march goes on from where the ray settled.
  var probing = false;
  var t_settled = 0.0;
  // A ray that runs out of steps is unresolved, never a miss: past the cap the loop samples the rest of the visible
  // interval evenly, through the same field call, and bisects the first sign change.
  let cap = max(min(maxSteps, 1024u), 1u);
  var searching = false;
  var search_dt = 0.0;
  var search_left = 0u;
  if (t0 <= t1) {
    for (var i = 0u; i < cap + ${String(fieldSearchSamples + fieldBisections)}u; i++) {
      if (i == cap) {
        // Steps that ran out mid-bracket still found the surface within it.
        if (refine > 0u) { break; }
        // The march proved [t0, t_prev] empty and nothing past it. The search ends where the visible interval does:
        // at its end, or where the next removed span starts (at once when the last sample stood at such a start).
        searching = true;
        let s1 = select(min(t1, tau_next_cut(t_prev)), t_prev, entering);
        search_dt = (s1 - t_prev) / ${fieldSearchSamples.toFixed(1)};
        search_left = ${String(fieldSearchSamples)}u;
        if (!(search_dt > 0.0)) { break; }
        t = t_prev + search_dt;
      }
      // A sample inside a removed span moves to where the ray leaves it; inside the solid there, it is the cap.
      var cut = false;
      if (refine == 0u && !searching) {
        let left = tau_leave_cuts(t, entering);
        entering = false;
        cut = left > t;
        t = left;
        if (t > t1) { ended = true; break; }
      }
      let d = ${field}(ro + rd * t${textureArguments});
      steps = i;
      if (refine > 0u) {
        if ((d > 0.0) == (d_prev > 0.0)) { a = t; } else { b = t; }
        refine -= 1u;
        t = select(0.5 * (a + b), b, refine == 0u);
        if (refine == 0u) { kind = select(1.0, 3.0, searching); break; }
        continue;
      }
      if (searching) {
        // Only a sign change brackets the surface, and the bisection places it. A small value is no evidence here:
        // a search sample may lie past a solid its spacing stepped over, beside the far side.
        if ((d > 0.0) != (d_prev > 0.0)) {
          a = t_prev;
          b = t;
          refine = ${String(fieldBisections)}u;
          t = 0.5 * (a + b);
          continue;
        }
        search_left -= 1u;
        if (search_left == 0u) { break; }
        t_prev = t;
        d_prev = d;
        t += search_dt;
        continue;
      }
      if (i == 0u && d < 0.0 && !cut && t0 <= 0.0) { inside = true; }
      // The prepass proved the space before its start empty, so a start in the solid disproves it: the field broke its
      // bound along the tile's centre ray. This ray marches its whole interval instead.
      if (i == 0u && d < march.x && !cut && t0 > max(span.x, 0.0)) {
        t = max(span.x, 0.0);
        t_prev = t;
        close_t = t;
        continue;
      }
      // The relaxed step left a gap between the two safe spheres: back to the safe step from the last sample.
      if (relaxed && !cut && abs(d) * march.y + r_prev < t - t_prev) {
        omega = 1.0;
        relaxed = false;
        t = t_prev + r_prev;
        on_start = false;
        at_end = false;
        continue;
      }
      relaxed = false;
      let probed = probing;
      probing = false;
      if (cut && d < march.x) { kind = 2.0; break; }
      // A ray that left the solid inside a removed span is outside where it leaves the span.
      if (cut) { inside = false; }
      let crossed = i > 0u && !cut && select((d < -march.x), (d > march.x), inside);
      if (crossed) {
        a = t_prev;
        b = t;
        refine = ${String(fieldBisections)}u;
        t = 0.5 * (a + b);
        continue;
      }
      // The closest approach, in pixels: where an unresolved ray with no sign change ahead is drawn. Only samples the
      // march stood on count, so it lies in the space the march proved empty, never behind the surface; a sample where
      // the ray leaves a removed span counts too, so a ray that starts inside one never falls back to removed space.
      if (!probed) {
        let ratio = abs(d) / max(0.5 * (cone.x + cone.y * t), 1.0e-30);
        if (ratio < close_ratio) {
          close_ratio = ratio;
          close_t = t;
        }
      }
      if (inside) {
        if (d > -march.x) { kind = 1.0; break; }
      } else if (d < march.x) {
        kind = 1.0;
        break;
      } else if (probed) {
        // The probe stayed outside: the ray passes an edge, or a wall thinner than the probe's step. The march goes
        // on by safe steps from where the ray settled.
        t = t_settled;
        settle = 0u;
        d_settle = 3.0e38;
        continue;
      } else if (!cut) {
        let half_pixel = 0.5 * (cone.x + cone.y * t);
        if (d < half_pixel && d < d_settle) {
          d_settle = d;
          settle += 1u;
          // A probe stays in visible space, short of the interval's end and of the next removed span; a sample at the
          // start of a removed span enters it first.
          let rate = (d_prev - d) / max(t - t_prev, 1.0e-30);
          let probe = min(min(t + 2.0 * d / max(rate, 1.0e-6), t1), tau_next_cut(t));
          if (settle >= ${String(fieldSettleSamples)}u && !at_end && !on_start && probe > t) {
            t_settled = t;
            t_prev = t;
            d_prev = d;
            t = probe;
            probing = true;
            continue;
          }
        } else {
          settle = 0u;
          d_settle = 3.0e38;
        }
      }
      if (at_end) { ended = true; break; }
      t_prev = t;
      d_prev = d;
      if (on_start) {
        on_start = false;
        entering = true;
        continue;
      }
      var slope_step = 1.0;
      if (flags.x > 0.5) {
        slope_step = max(1.0, length(tau_taps(ro + rd * t, march.x${textureArguments})) / (4.0 * march.x));
      }
      var radius = max(abs(d), select(0.0, march.x, inside)) / slope_step * march.y;
      let r_most = r_held + (t - t_held);
      if (flags.x < 0.5 && radius > r_most * 1.001 + march.x) {
        radius = r_most;
        share = ${fieldBrokenBoundShare.toFixed(2)};
        omega = 1.0;
      }
      r_held = radius;
      t_held = t;
      r_prev = radius * share;
      relaxed = omega > 1.0 && !inside;
      t += r_prev * select(1.0, omega, relaxed);
      // A step stops where the next removed span starts, so a crossed bracket never holds removed space.
      let next_cut = tau_next_cut(t_prev);
      on_start = next_cut <= t;
      t = min(t, next_cut);
      if (t > t1) {
        t = t1;
        at_end = true;
        on_start = false;
      }
    }
    // Steps that ran out mid-bracket still found the surface within it.
    if (refine > 0u) {
      t = b;
      kind = select(1.0, 3.0, searching);
      placed = select(0.0, 1.0, searching);
    } else if (kind > 2.5) {
      // The search's bisection ran to its end.
      placed = 1.0;
    } else if (kind < 0.5 && !ended) {
      // Unresolved with no sign change ahead: drawn at its closest approach, never as background.
      t = close_t;
      kind = 3.0;
    }
  }
  if (kind > 0.5) {
    let p = ro + rd * t;
    if (kind > 1.5 && kind < 2.5) {
      tau_hit_normal = tau_cut_face;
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
  return vec4f(t, kind, f32(steps), placed);
}`;
  const probe = `fn tau_probe(p: vec3f${program.time ? ', clock: f32' : ''}${slots
    .map((slot, index) => `, ${slotParameters[index]!}: ${argumentType(slot.type)}`)
    .join('')}${textureDeclarations}) -> f32 {
  ${assignments.join('\n  ')}
  return ${field}(p${textureArguments});
}`;
  // The cone prepass (blueprint section 3, the proof of spike S2b). Every ray of a tile lies within angle A of its
  // centre ray (perspective: one eye, spread.y = sin A) or within spread.x of it (orthographic: parallel rays from one
  // plane, a cylinder). A sample at t on the centre ray with safe radius R, the march's own rule field * stepScale,
  // proves the ball B(p, R) empty of surface; with R > lateral = spread.x + t sin A the ball holds every tile ray for
  // its parameters in [t cos A - reach, t cos A + reach], reach = sqrt(R^2 - lateral^2), and the next sample stands at
  // the end of what is proved, so the proved intervals join. A ball whose centre lies outside the solid and that holds
  // no surface lies outside the solid: a removed section span inside it holds no cap either, so a start never skips a
  // kept surface or a cap. The centre ray is clipped to the box grown by the cone's largest radius, so its interval
  // holds every tile ray's interval in the box; a sample outside the box is taken at the nearest box point and loses
  // the distance to it, so the field is never called outside the bounds. A sample inside the solid (the eye inside
  // it) proves nothing and the start stays where it is. A radius that outgrows the distance from the last sample breaks
  // the bound the proof rests on: the tile holds it to that growth and trusts a share of it from there on, as the march
  // does, and a start that still lands in the solid is caught by the march's first sample.
  const cone = `fn tau_cone(
  ro: vec3f, rd: vec3f, spread: vec2f, tFrom: f32, boundsMin: vec3f, boundsMax: vec3f, march: vec4f${
    program.time ? ', clock: f32' : ''
  }${slots.map((slot, index) => `, ${slotParameters[index]!}: ${argumentType(slot.type)}`).join('')}${textureDeclarations}
) -> f32 {
  ${assignments.join('\n  ')}
  let sin_a = spread.y;
  // A tile whose rays are not all within a right angle of its centre ray: no ball proof, every ray starts at 0.
  if (!(sin_a < 1.0)) { return 0.0; }
  let cos_a = sqrt(max(1.0 - sin_a * sin_a, 0.0));
  let far = length(max(abs(boundsMin - ro), abs(boundsMax - ro)));
  let grow = vec3f(spread.x + 2.0 * far * sin_a);
  let span = tau_clip_box(ro, rd, boundsMin - grow, boundsMax + grow, 0.0);
  // No tile ray meets the bounds, or the parent tile proved all of them misses.
  if (span.x > span.y || tFrom > 1.0e37) { return 3.0e38; }
  var free = max(max(span.x, 0.0), tFrom);
  var r_held = 3.0e37;
  var q_held = vec3f(0.0);
  var share = 1.0;
  for (var i = 0u; i < ${String(fieldConeSamples)}u; i++) {
    if (free > span.y) { return 3.0e38; }
    let p = ro + rd * free;
    let q = clamp(p, boundsMin, boundsMax);
    var safe = ${field}(q${textureArguments}) * march.y;
    let r_most = r_held + length(q - q_held);
    if (safe > r_most * 1.001 + march.x) {
      safe = r_most;
      share = ${fieldBrokenBoundShare.toFixed(2)};
    }
    r_held = safe;
    q_held = q;
    let radius = safe * share - length(p - q);
    let lateral = spread.x + free * sin_a;
    if (!(radius > lateral)) { break; }
    let next = free * cos_a + sqrt(radius * radius - lateral * lateral);
    if (!(next > free)) { break; }
    free = next;
  }
  // Rounding slack: a start a little short of what was proved.
  return max(free - 1.0e-3 - 1.0e-5 * free, 0.0);
}`;
  return { glue, entry, probe, cone, slotParameters, textureParameters, sectionParameters };
}
