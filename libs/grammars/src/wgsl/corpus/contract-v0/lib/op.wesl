// tau::op — combinations of two distances.
// `union` is a reserved word in WGSL, so every operator carries its edge treatment in the name.

fn union_sharp(a: f32, b: f32) -> f32 {
  return min(a, b);
}

fn subtract_sharp(a: f32, b: f32) -> f32 {
  return max(a, -b);
}

fn intersect_sharp(a: f32, b: f32) -> f32 {
  return max(a, b);
}

/// Union with a fillet-like blend of width `k` millimetres. `k = 0` is a sharp union.
fn union_round(a: f32, b: f32, k: f32) -> f32 {
  let w = max(k, 1.0e-6);
  let h = max(w - abs(a - b), 0.0) / w;
  return min(a, b) - h * h * w * 0.25;
}

/// Subtraction with a blend of width `k` millimetres.
fn subtract_round(a: f32, b: f32, k: f32) -> f32 {
  return -union_round(-a, b, k);
}

/// Intersection with a blend of width `k` millimetres.
fn intersect_round(a: f32, b: f32, k: f32) -> f32 {
  return -union_round(-a, -b, k);
}
