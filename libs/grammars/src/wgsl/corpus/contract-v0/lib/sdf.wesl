// tau::sdf — distance primitives. Model space: millimetres, Z up, right-handed.
// Every function returns a signed distance in millimetres: negative inside.

/// Sphere of radius `r` centred on the origin.
fn sphere(p: vec3f, r: f32) -> f32 {
  return length(p) - r;
}

/// Box with half extents `half`, edges rounded by `r`, centred on the origin.
fn round_box(p: vec3f, half: vec3f, r: f32) -> f32 {
  let q = abs(p) - half + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

/// Infinite cylinder of radius `r` along Z.
fn cylinder_z(p: vec3f, r: f32) -> f32 {
  return length(p.xy) - r;
}

/// Cylinder of radius `r` along Z between `z0` and `z1`.
fn capped_cylinder_z(p: vec3f, r: f32, z0: f32, z1: f32) -> f32 {
  let mid = 0.5 * (z0 + z1);
  let d = vec2f(length(p.xy) - r, abs(p.z - mid) - 0.5 * (z1 - z0));
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
