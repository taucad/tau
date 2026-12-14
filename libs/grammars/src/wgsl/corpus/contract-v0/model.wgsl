// Bracket: a rounded plate with a boss blended onto it and a hole through both.
// Millimetres, Z up.
import tau::sdf::{round_box, capped_cylinder_z, cylinder_z};
import tau::op::{union_round, subtract_sharp};
import tau::material::{Material, pbr, mix_material};
import tau::color::srgb;

// Plate width.
// @param min=30 max=90 step=1 unit=mm
override width: f32 = 60.0;

// Height of the boss above the plate.
// @param min=4 max=30 step=0.5 unit=mm
override boss_height: f32 = 12.0;

// Diameter of the through hole.
// @param min=4 max=20 step=0.5 unit=mm
override hole_diameter: f32 = 10.0;

// Width of the blend between plate and boss. 0 is a sharp corner.
// @param min=0 max=10 step=0.25 unit=mm
override blend: f32 = 4.0;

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
