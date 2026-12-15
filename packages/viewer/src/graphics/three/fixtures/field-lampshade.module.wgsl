

// "Lattice Bell": a desk-lamp shade with a bell profile and a diamond lattice of crossing spiral ribs.
// The ribs stand proud of a thin inner skin that glows when printed in white/translucent filament
// (set Skin Thickness to 0 for an open lattice that throws light patterns). A flat top plate with a
// socket hole and vent holes mounts it on a lamp-holder shade ring. Solid zig-zag bands finish both rims.
// Modelled the way it hangs (plate on top); print it upside down, standing on the plate: every surface
// then leans less than 45 degrees and needs no supports. Sizes in millimetres.
// Overall height.
// @param min=80 max=200 step=1 unit=mm
var<private> m_height: f32;

// Diameter at the open bottom rim.
// @param min=100 max=260 step=1 unit=mm
var<private> m_rim_diameter: f32;

// Outside diameter at the top, where the mounting plate is.
// @param min=60 max=160 step=1 unit=mm
var<private> m_top_diameter: f32;

// Bell curvature (1 is a straight cone; higher is more bell-shaped).
// @param min=1 max=2 step=0.05
var<private> m_bell: f32;

// Socket hole in the top plate (about 40 mm for an E27 shade ring; measure yours).
// @param min=20 max=60 step=0.1 unit=mm
var<private> m_socket_hole: f32;

// Top plate thickness.
// @param min=2 max=6 step=0.1 unit=mm
var<private> m_plate_thickness: f32;

// Number of vent holes in the top plate.
// @param min=0 max=16 step=1
var<private> m_vents: i32;

// Overall shell thickness (ribs plus skin).
// @param min=1.2 max=4 step=0.1 unit=mm
var<private> m_wall: f32;

// Inner glowing skin thickness (0 for an open lattice).
// @param min=0 max=1.6 step=0.1 unit=mm
var<private> m_skin: f32;

// Number of ribs spiralling each way.
// @param min=8 max=48 step=1
var<private> m_ribs: i32;

// Rib width.
// @param min=1.5 max=8 step=0.1 unit=mm
var<private> m_rib_width: f32;

// Rib steepness at the rim, from horizontal (keep 50 or more to print without supports).
// @param min=50 max=80 step=1 unit=deg
var<private> m_rib_angle: f32;

// Solid band height at the bottom rim.
// @param min=2 max=30 step=0.5 unit=mm
var<private> m_bottom_band: f32;

// Solid band height under the top plate.
// @param min=2 max=40 step=0.5 unit=mm
var<private> m_top_band: f32;

const m_PI = 3.14159265;

const m_TAU = 6.2831853;

const m_bounds_min = vec3f(-132.0, -132.0, -1.0);

const m_bounds_max = vec3f(132.0, 132.0, 202.0);

fn m_smin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Bell profile: vertical at the plate, flaring toward the rim.
fn m_profile(z: f32) -> f32 {
  let t = clamp(z / m_height, 0.0, 1.0);
  let rt = 0.5 * m_top_diameter;
  let rb = 0.5 * m_rim_diameter;
  return rt + (rb - rt) * pow(1.0 - t, m_bell);
}

fn m_field(p: vec3f) -> f32 {
  let rho = length(p.xy);
  let theta = atan2(p.y, p.x);
  let r = m_profile(p.z);
  let s = rho - r; // radial offset from the outer surface (negative inside)

  // ---------- Shell ----------
  var shell = max(abs(s + 0.5 * m_wall) - 0.5 * m_wall, max(-p.z, p.z - m_height));
  // Rounded bead on the bottom rim.
  let bead_z = 0.5 * m_wall;
  if (p.z < bead_z) {
    shell = max(shell, length(vec2f(s + 0.5 * m_wall, p.z - bead_z)) - 0.5 * m_wall);
  }

  // ---------- Diamond lattice ----------
  let n = f32(m_ribs);
  let k = n / (0.5 * m_rim_diameter * tan(radians(m_rib_angle)));
  let zl = p.z - m_bottom_band;
  let g1 = n * theta + k * zl;
  let g2 = n * theta - k * zl;
  let grad = sqrt(n * n / max(rho * rho, 1.0) + k * k);
  let w1 = g1 - m_TAU * round(g1 / m_TAU);
  let w2 = g2 - m_TAU * round(g2 / m_TAU);
  var lattice = min(abs(w1), abs(w2)) / grad - 0.5 * m_rib_width;

  // A window only opens when its whole diamond clears both bands, so band edges follow the ribs
  // (no flat ceilings to bridge).
  let m = floor(g1 / m_TAU);
  let q = floor(g2 / m_TAU);
  let zc = m_bottom_band + m_PI * (m - q) / k;
  let half = m_PI / k;
  let open = zc - half >= m_bottom_band && zc + half <= m_height - m_top_band;
  if (!open) {
    lattice = -1.0;
  }

  // Inner skin behind the windows.
  var keep = lattice;
  if (m_skin > 0.05) {
    keep = min(keep, abs(s + m_wall - 0.5 * m_skin) - 0.5 * m_skin);
  }
  var d = max(shell, keep);

  // ---------- Top plate with socket hole and vents ----------
  var plate = max(abs(p.z - (m_height - 0.5 * m_plate_thickness)) - 0.5 * m_plate_thickness, s + 0.5 * m_wall);
  plate = max(plate, 0.5 * m_socket_hole - rho);
  if (m_vents > 0) {
    let rv_in = 0.5 * m_socket_hole + 4.0;
    let rv_out = m_profile(m_height) - m_wall - 5.0;
    let rv = 0.5 * (rv_in + rv_out);
    let vr = clamp(0.5 * (rv_out - rv_in), 1.0, 4.0);
    let cell = m_TAU / f32(m_vents);
    let a = theta + 0.5 * cell;
    let la = a - cell * round(a / cell);
    let vp = vec2f(rho * cos(la) - rv, rho * sin(la));
    plate = max(plate, vr - length(vp));
  }
  // Fillet where the plate meets the shell (on top of the plate while printing).
  d = m_smin(d, plate, 3.0);
  // Keep the outside of the shell and the socket hole crisp.
  d = max(d, max(s, p.z - m_height));
  d = max(d, 0.5 * m_socket_hole - rho);
  return 0.8 * d;
}