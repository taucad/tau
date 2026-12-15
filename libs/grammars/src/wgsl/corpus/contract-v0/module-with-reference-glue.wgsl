

// Plate width.
// @param min=30 max=90 step=1 unit=mm
var<private> width: f32;

// Height of the boss above the plate.
// @param min=4 max=30 step=0.5 unit=mm
var<private> boss_height: f32;

// Diameter of the through hole.
// @param min=4 max=20 step=0.5 unit=mm
var<private> hole_diameter: f32;

// Width of the blend between plate and boss. 0 is a sharp corner.
// @param min=0 max=10 step=0.25 unit=mm
var<private> blend: f32;

// The box that contains the surface for every allowed parameter value.
const bounds_min = vec3f(-46.0, -21.0, -9.0);

const bounds_max = vec3f(46.0, 21.0, 39.0);

fn hole(p: vec3f) -> f32 {
  return cylinder_z(p, 0.5 * hole_diameter);
}

fn field(p: vec3f) -> f32 {
  let plate = round_box(p, vec3f(0.5 * width, 20.0, 8.0), 3.0);
  let boss = capped_cylinder_z(p, 14.0, 0.0, 8.0 + boss_height);
  let body = union_round(plate, boss, blend);
  return subtract_sharp(body, hole(p));
}

fn material(p: vec3f) -> Material {
  let anodised = pbr(srgb(vec3f(0.16, 0.36, 0.78)), 0.55, 0.0);
  let brass = pbr(srgb(vec3f(0.80, 0.62, 0.26)), 0.30, 1.0);
  // Brass inside the bore, fading to the body colour over 1.5 mm around its rim.
  return mix_material(brass, anodised, smoothstep(0.0, 1.5, hole(p)));
}

/// Infinite cylinder of radius `r` along Z.
fn cylinder_z(p: vec3f, r: f32) -> f32 {
  return length(p.xy) - r;
}

/// Box with half extents `half`, edges rounded by `r`, centred on the origin.
fn round_box(p: vec3f, half: vec3f, r: f32) -> f32 {
  let q = abs(p) - half + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

/// Cylinder of radius `r` along Z between `z0` and `z1`.
fn capped_cylinder_z(p: vec3f, r: f32, z0: f32, z1: f32) -> f32 {
  let mid = 0.5 * (z0 + z1);
  let d = vec2f(length(p.xy) - r, abs(p.z - mid) - 0.5 * (z1 - z0));
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}

/// Union with a fillet-like blend of width `k` millimetres. `k = 0` is a sharp union.
fn union_round(a: f32, b: f32, k: f32) -> f32 {
  let w = max(k, 1.0e-6);
  let h = max(w - abs(a - b), 0.0) / w;
  return min(a, b) - h * h * w * 0.25;
}

fn subtract_sharp(a: f32, b: f32) -> f32 {
  return max(a, -b);
}

fn pbr(color: vec3f, roughness: f32, metallic: f32) -> Material {
  return Material(color, roughness, metallic);
}

// tau::color — colour-space helpers.
/// Convert an sRGB colour (what a colour picker shows) to the linear RGB a `Material` holds.
fn srgb(c: vec3f) -> vec3f {
  let low = c / 12.92;
  let high = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, c <= vec3f(0.04045));
}

/// Linear blend of two materials; `t = 0` is `a`, `t = 1` is `b`.
fn mix_material(a: Material, b: Material, t: f32) -> Material {
  return Material(mix(a.color, b.color, t), mix(a.roughness, b.roughness, t), mix(a.metallic, b.metallic, t));
}

// tau::material — the surface description `material(p)` returns.
// Build values with the functions below, never with `Material(...)`:
// the struct gains members in later contract versions.
struct Material {
  /// Base colour, linear RGB (the glTF `baseColorFactor` convention).
  color: vec3f,
  /// 0 is a mirror, 1 is fully diffuse.
  roughness: f32,
  /// 0 is a dielectric, 1 is a metal.
  metallic: f32,
}

// ---- host glue, generated from the manifest; appended after the module so module lines keep their numbers ----
struct tau_Params { width: f32, boss_height: f32, hole_diameter: f32, blend: f32 }
struct tau_View { clip_to_model: mat4x4f, eye: vec3f, max_steps: u32, bounds_min: vec3f, step_scale: f32, bounds_max: vec3f, hit_epsilon: f32 }
@group(0) @binding(0) var<uniform> tau_params: tau_Params;
@group(0) @binding(1) var<uniform> tau_view: tau_View;
fn tau_bind() { width = tau_params.width; boss_height = tau_params.boss_height; hole_diameter = tau_params.hole_diameter; blend = tau_params.blend; }
fn tau_normal(p: vec3f, e: f32) -> vec3f {
  // four tetrahedral taps written as a loop over one call site
  var n = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let k = vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;
    n += k * field(p + k * e);
  }
  return normalize(n);
}
struct tau_Hit { t: f32, steps: u32, hit: bool }
fn tau_march(origin: vec3f, direction: vec3f, t_min: f32, t_max: f32) -> tau_Hit {
  var t = t_min;
  for (var i = 0u; i < tau_view.max_steps; i++) {
    let d = field(origin + direction * t);
    if (d < tau_view.hit_epsilon) { return tau_Hit(t, i, true); }
    t += d * tau_view.step_scale;
    if (t > t_max) { break; }
  }
  return tau_Hit(t, tau_view.max_steps, false);
}
struct tau_VertexOut { @builtin(position) position: vec4f, @location(0) ndc: vec2f }
@vertex fn tau_vertex(@builtin(vertex_index) i: u32) -> tau_VertexOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return tau_VertexOut(vec4f(xy, 0.0, 1.0), xy);
}
struct tau_FragmentOut { @location(0) color: vec4f, @location(1) normal: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn tau_fragment(in: tau_VertexOut) -> tau_FragmentOut {
  tau_bind();
  let far = tau_view.clip_to_model * vec4f(in.ndc, 1.0, 1.0);
  let direction = normalize(far.xyz / far.w - tau_view.eye);
  let inv = 1.0 / direction;
  let a = (tau_view.bounds_min - tau_view.eye) * inv;
  let b = (tau_view.bounds_max - tau_view.eye) * inv;
  let lo = min(a, b);
  let hi = max(a, b);
  let t_min = max(max(lo.x, max(lo.y, lo.z)), 0.0);
  let t_max = min(hi.x, min(hi.y, hi.z));
  if (t_min > t_max) { discard; }
  let hit = tau_march(tau_view.eye, direction, t_min, t_max);
  if (!hit.hit) { discard; }
  let p = tau_view.eye + direction * hit.t;
  let n = tau_normal(p, 2.0 * tau_view.hit_epsilon);
  let m = material(p);
  let lit = m.color * (0.25 + 0.75 * max(dot(n, normalize(vec3f(0.4, -0.5, 0.8))), 0.0));
  return tau_FragmentOut(vec4f(lit, 1.0), vec4f(n * 0.5 + 0.5, m.roughness), 0.5);
}
// compute consumer (mesher, bounds, headless sampler): the same entry in a compute stage
@group(1) @binding(0) var<storage, read_write> tau_samples: array<f32>;
@compute @workgroup_size(64) fn tau_sample(@builtin(global_invocation_id) id: vec3u) {
  tau_bind();
  let n = 32u;
  let c = vec3f(f32(id.x % n), f32((id.x / n) % n), f32(id.x / (n * n))) / f32(n - 1u);
  tau_samples[id.x] = field(mix(tau_view.bounds_min, tau_view.bounds_max, c));
}
