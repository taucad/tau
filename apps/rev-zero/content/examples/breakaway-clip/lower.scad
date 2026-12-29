// The lower half: two springy hooks above, and an eye for the ring below.
$fn = 48;

module slab(w, t, h, r = 3) {
    linear_extrude(h) offset(r) square([w - 2 * r, t - 2 * r], center = true);
}
for (side = [-1, 1]) translate([side * 6.7 - 1.7, -2, -1]) cube([3.4, 4, 11]);
for (side = [-1, 1]) translate([0, 2, 0]) rotate([90, 0, 0]) linear_extrude(4)
    polygon([[side * 8, 4.4], [side * 10.4, 4.6], [side * 8, 9.6], [side * 6, 9.6], [side * 6, 4.4]]);
difference() {
    translate([0, 0, -18]) slab(24, 12, 17.8);
    translate([0, -10, -11]) rotate([-90, 0, 0]) cylinder(h = 20, d = 10);
}
