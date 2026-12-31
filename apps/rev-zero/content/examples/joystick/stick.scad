// A stick that turns about the middle of its ball, the origin.
length = 62; // [50:1:80]
$fn = 96;

sphere(r = 14);
cylinder(r = 4, h = length - 6);
// A rubber boot.
translate([0, 0, 11]) cylinder(r1 = 9, r2 = 4.6, h = 9);
