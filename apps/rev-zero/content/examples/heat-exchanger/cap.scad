// The machined end cap, with a dome that spreads the flow over the core and a port on the axis.
include <shared/sizes.scad>
use <shared/pattern.scad>

// Height of the port (mm)
port_height = 18; // [8:1:40]
/* [Hidden] */
$fn = 96;
plate = 10;

difference() {
    union() {
        rounded_plate(flange, plate);
        translate([0, 0, plate]) cylinder(h = 10, r1 = core_radius + shell, r2 = port_inside / 2 + 5);
        cylinder(h = plate + port_height, d = port_inside + 8);
    }
    translate([0, 0, -0.01]) cylinder(h = plate + 4, r1 = core_radius, r2 = port_inside / 2);
    cylinder(h = 100, d = port_inside);
    at_bolts() translate([0, 0, -1]) cylinder(h = plate + 2, d = bolt_diameter + 0.5, $fn = 32);
}
