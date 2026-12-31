// A weight with an eye at its origin.
$fn = 64;
translate([0, 0, -8]) cylinder(r = 3, h = 8);
translate([0, 0, 0]) rotate([90, 0, 0]) rotate_extrude() translate([3.4, 0]) circle(r = 1.2, $fn = 24);
translate([0, 0, -58]) hull() { cylinder(r = 15, h = 50); translate([0, 0, 2]) cylinder(r = 17, h = 44); }
