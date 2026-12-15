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

fn pbr(color: vec3f, roughness: f32, metallic: f32) -> Material {
  return Material(color, roughness, metallic);
}

fn matte(color: vec3f) -> Material {
  return Material(color, 0.9, 0.0);
}

/// Linear blend of two materials; `t = 0` is `a`, `t = 1` is `b`.
fn mix_material(a: Material, b: Material, t: f32) -> Material {
  return Material(mix(a.color, b.color, t), mix(a.roughness, b.roughness, t), mix(a.metallic, b.metallic, t));
}
