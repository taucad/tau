// What a finger pulls on. The spring ends at the origin.
$fn = 48;
cylinder(h = 5, d = 12);
translate([0, 0, -5]) cylinder(h = 6, d = 4);
translate([0, 0, -17]) rotate([90, 0, 0]) rotate_extrude() translate([12, 0]) circle(d = 4);
