include <shape.scad>

// The bone of the upper arm. The origin is the middle of the elbow and Z points down, so its head is at -300.
$fn = 36;

mirror([0, 0, 1]) {
    skin([[14, 22, 7, 0], [24, 24, 7, 1], [42, 16, 8, 1], [70, 11.5, 9.5, 0], [110, 10.5, 10, 0], [160, 11.5, 11, 0], [210, 12, 11.5, 0], [250, 14, 13, 0], [275, 19, 17, 0], [292, 20, 17, 0]]);
    translate([0, 0, 301]) sphere(d = 48);
    // The knob beside the head, on the outer side.
    translate([17, -4, 284]) scale([0.8, 1, 1.3]) sphere(d = 24);
}
// The rollers that the forearm turns on, held between the two ridges above them.
translate([-9, 0, 0]) rotate([0, 90, 0]) cylinder(h = 22, d1 = 27, d2 = 22, center = true);
translate([12, 0, 0]) sphere(d = 22);
for (side = [-1, 1]) hull() {
    translate([side * 17, 0, -4]) rotate([0, 90, 0]) cylinder(h = 8, d = 16, center = true);
    translate([side * 17, 1, -30]) scale([5, 5, 1]) sphere(r = 1);
}
