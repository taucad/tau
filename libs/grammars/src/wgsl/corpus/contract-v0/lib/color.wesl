// tau::color — colour-space helpers.

/// Convert an sRGB colour (what a colour picker shows) to the linear RGB a `Material` holds.
fn srgb(c: vec3f) -> vec3f {
  let low = c / 12.92;
  let high = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(high, low, c <= vec3f(0.04045));
}
