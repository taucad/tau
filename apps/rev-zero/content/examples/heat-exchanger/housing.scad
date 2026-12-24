// The machined housing: a tube between two flanges, with a port on each side.
include <shared/sizes.scad>
use <shared/pattern.scad>

// Take a quarter away to see the core
cutaway = false;
/* [Hidden] */
$fn = 96;
inside = core_radius + gap;

module port() {
    rotate([0, 90, 0]) cylinder(h = flange / 2 + 6, d = port_inside + 8);
}

module port_hole() {
    rotate([0, 90, 0]) cylinder(h = flange, d = port_inside);
}

difference() {
    union() {
        cylinder(h = core_length, r = inside + shell);
        rounded_plate(flange, flange_thickness);
        translate([0, 0, core_length - flange_thickness]) rounded_plate(flange, flange_thickness);
        translate([0, 0, 22]) port();
        translate([0, 0, core_length - 22]) rotate([0, 0, 180]) port();
    }
    translate([0, 0, -1]) cylinder(h = core_length + 2, r = inside);
    translate([0, 0, 22]) port_hole();
    translate([0, 0, core_length - 22]) rotate([0, 0, 180]) port_hole();
    at_bolts() translate([0, 0, -1]) cylinder(h = core_length + 2, d = bolt_diameter + 0.5, $fn = 32);
    if (cutaway) translate([-flange, -flange, -1]) cube([flange, flange, core_length + 2]);
}
