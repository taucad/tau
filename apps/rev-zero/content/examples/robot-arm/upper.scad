// The upper arm: two plates with a web between them. The origin is the shoulder, and the elbow is 90 mm above it.
$fn = 64;

module outline() {
    difference() {
        hull() {
            circle(d = 24);
            translate([0, 90]) circle(d = 20);
        }
        circle(d = 8.4);
        translate([0, 90]) circle(d = 6.4);
        hull() {
            translate([0, 24]) circle(d = 9);
            translate([0, 64]) circle(d = 7);
        }
    }
}
module upright() {
    rotate([90, 0, 90]) children();
}
for (side = [-1, 1]) translate([side * 9 - 2, 0, 0]) upright() linear_extrude(4) outline();
for (side = [-1, 1]) translate([-8, side * 8 - 1.5, 24]) cube([16, 3, 34]);
