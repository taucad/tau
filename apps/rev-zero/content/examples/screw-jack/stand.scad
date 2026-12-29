// The stand, with a hole for the screw. The origin is in the middle of its bottom.
$fn = 96;

difference() {
    union() {
        cylinder(h = 8, d = 100);
        translate([0, 0, 8]) cylinder(h = 72, d1 = 78, d2 = 40);
    }
    translate([0, 0, 12]) cylinder(h = 80, d = 18);
    // Openings that save iron and show the screw.
    for (turn = [0:90:270]) rotate([0, 0, turn]) hull() {
        translate([0, 0, 28]) rotate([90, 0, 0]) cylinder(h = 60, d = 20);
        translate([0, 0, 56]) rotate([90, 0, 0]) cylinder(h = 60, d = 10);
    }
}
