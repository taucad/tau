// A bent rod that the clip hangs on.
$fn = 40;
d = 8;

translate([0, 40, 10]) cylinder(h = 175, d = d);
translate([0, 40, 185]) sphere(d = d);
translate([0, 40, 185]) rotate([90, 0, 0]) cylinder(h = 40, d = d);
translate([0, 0, 185]) sphere(d = d);
translate([0, 0, 178]) cylinder(h = 7, d = d);
