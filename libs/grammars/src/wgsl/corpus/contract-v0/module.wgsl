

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
