// The upper half: a sleeve that the lower half snaps into. The origin is where the two meet.
$fn = 48;

module slab(w, t, h, r = 3) {
    linear_extrude(h) offset(r) square([w - 2 * r, t - 2 * r], center = true);
}
difference() {
    slab(24, 12, 18);
    translate([0, 0, -1]) slab(17.4, 6.4, 13, 1);
    // Windows that the hooks look out of.
    for (side = [-1, 1]) translate([side * 11 - 3, -2.2, 4]) cube([6, 4.4, 5]);
}
