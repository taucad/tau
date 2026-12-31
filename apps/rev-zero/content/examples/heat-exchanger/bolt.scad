// A socket head bolt. It hangs from the origin, head up.
include <shared/sizes.scad>

// Length under the head (mm)
length = 18; // [8:1:60]
/* [Hidden] */
$fn = 32;

difference() {
    cylinder(h = bolt_diameter, d = bolt_diameter * 1.7);
    translate([0, 0, bolt_diameter / 2]) cylinder(h = bolt_diameter, d = bolt_diameter * 0.9, $fn = 6);
}
translate([0, 0, -length]) cylinder(h = length, d = bolt_diameter);
