/**
 * The `tau` WESL library a raw model imports (`import tau::sdf::round_box;`), contract v0 section 4.3. Model space is
 * millimetres, Z up; every distance is signed, negative inside. Linked into `module.code` like the model's own code,
 * so it follows the same contract rules.
 */
export const tauLibrary: Readonly<Record<string, string>> = {
  sdf: `// tau::sdf — distance primitives. Model space: millimetres, Z up, right-handed.
// Every function returns a signed distance in millimetres: negative inside.

/// Sphere of radius \`r\` centred on the origin.
fn sphere(p: vec3f, r: f32) -> f32 {
  return length(p) - r;
}

/// Box with half extents \`half\`, edges rounded by \`r\`, centred on the origin.
fn round_box(p: vec3f, half: vec3f, r: f32) -> f32 {
  let q = abs(p) - half + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

/// Infinite cylinder of radius \`r\` along Z.
fn cylinder_z(p: vec3f, r: f32) -> f32 {
  return length(p.xy) - r;
}

/// Cylinder of radius \`r\` along Z between \`z0\` and \`z1\`.
fn capped_cylinder_z(p: vec3f, r: f32, z0: f32, z1: f32) -> f32 {
  let mid = 0.5 * (z0 + z1);
  let d = vec2f(length(p.xy) - r, abs(p.z - mid) - 0.5 * (z1 - z0));
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
`,
  op: `// tau::op — combinations of two distances.
// \`union\` is a reserved word in WGSL, so every operator carries its edge treatment in the name.

fn union_sharp(a: f32, b: f32) -> f32 {
  return min(a, b);
}

fn subtract_sharp(a: f32, b: f32) -> f32 {
  return max(a, -b);
}

fn intersect_sharp(a: f32, b: f32) -> f32 {
  return max(a, b);
}

/// Union with a fillet-like blend of width \`k\` millimetres. \`k = 0\` is a sharp union.
fn union_round(a: f32, b: f32, k: f32) -> f32 {
  let w = max(k, 1.0e-6);
  let h = max(w - abs(a - b), 0.0) / w;
  return min(a, b) - h * h * w * 0.25;
}

/// Subtraction with a blend of width \`k\` millimetres.
fn subtract_round(a: f32, b: f32, k: f32) -> f32 {
  return -union_round(-a, b, k);
}

/// Intersection with a blend of width \`k\` millimetres.
fn intersect_round(a: f32, b: f32, k: f32) -> f32 {
  return -union_round(-a, -b, k);
}
`,
  material: `// tau::material — the surface description \`material(p)\` returns.
// Build values with the functions below, never with \`Material(...)\`:
// the struct gains members in later contract versions.

struct Material {
  /// Base colour, linear RGB (the glTF \`baseColorFactor\` convention).
  color: vec3f,
  /// 0 is a mirror, 1 is fully diffuse.
  roughness: f32,
  /// 0 is a dielectric, 1 is a metal.
  metallic: f32,
}

fn pbr(color: vec3f, roughness: f32, metallic: f32) -> Material {
  return Material(color, roughness, metallic);
}

fn matte(color: vec3f) -> Material {
  return Material(color, 0.9, 0.0);
}

/// Linear blend of two materials; \`t = 0\` is \`a\`, \`t = 1\` is \`b\`.
fn mix_material(a: Material, b: Material, t: f32) -> Material {
  return Material(mix(a.color, b.color, t), mix(a.roughness, b.roughness, t), mix(a.metallic, b.metallic, t));
}
`,
  color: `// tau::color — colour-space helpers.

/// Convert an sRGB colour (what a colour picker shows) to the linear RGB a \`Material\` holds.
fn srgb(c: vec3f) -> vec3f {
  let low = c / 12.92;
  let high = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, c <= vec3f(0.04045));
}
`,
};
