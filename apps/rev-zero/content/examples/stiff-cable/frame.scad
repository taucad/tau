// A foot, a post with an arm that carries the wheel, and the sleeve that the cable goes into.
$fn = 48;
hull() for (x = [-60, 60], y = [-38, 38]) translate([x, y, 0]) { cylinder(r = 9, h = 10); cylinder(r = 7, h = 12); }
translate([-8, 14, 10]) cube([16, 14, 220]);
translate([0, 28, 220]) rotate([90, 0, 0]) cylinder(r = 12, h = 14);
translate([0, 15, 220]) rotate([90, 0, 0]) cylinder(r = 3, h = 20);
// The sleeve.
translate([20, 0, 10]) difference() { cylinder(r = 5, h = 60); translate([0, 0, 1]) cylinder(r = 1.6, h = 60); }
