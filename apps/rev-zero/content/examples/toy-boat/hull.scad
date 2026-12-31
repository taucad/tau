// A toy boat with a hollow for the cargo.
long = 160; // [100:5:240]
wide = 60; // [40:2:100]
high = 32; // [20:1:50]
wall = 6; // [3:0.5:10]
/* [Hidden] */
$fn = 64;

module body(long, wide, high) hull() {
    translate([-long / 2, -wide / 2, high - 1]) cube([long * 0.62, wide, 1]);
    translate([-long / 2 + 6, -wide * 0.38, 0]) cube([long * 0.56, wide * 0.76, 1]);
    // The bow.
    translate([long / 2 - 3, 0, high - 1]) cylinder(r = 3, h = 1);
    translate([long * 0.3, 0, 0]) cylinder(r = 3, h = 1);
}

difference() {
    body(long, wide, high);
    translate([-wall / 2, 0, wall]) body(long - 5 * wall, wide - 2 * wall, high);
}
