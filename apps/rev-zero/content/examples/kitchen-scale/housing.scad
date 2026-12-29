// The housing: a rounded box with a collar on top, into which the pan's rod goes.
$fn = 64;

module rounded(size, r) {
    hull() for (x = [-1, 1], y = [-1, 1]) translate([x * (size[0] / 2 - r), y * (size[1] / 2 - r), 0]) {
        cylinder(h = 1, r = r - 3);
        translate([0, 0, 4]) cylinder(h = size[2] - 8, r = r);
        translate([0, 0, size[2] - 1]) cylinder(h = 1, r = r - 3);
    }
}

difference() {
    union() {
        translate([0, 0, 4]) rounded([124, 108, 72], 16);
        translate([0, 0, 75]) cylinder(h = 5, d1 = 54, d2 = 48);
        for (x = [-44, 44], y = [-36, 36]) translate([x, y, 0]) cylinder(h = 6, d1 = 12, d2 = 15);
    }
    translate([0, 0, 40]) cylinder(h = 60, d = 13);
    // The dial lies in this.
    translate([0, -53, 40]) rotate([90, 0, 0]) cylinder(h = 10, d = 65);
}
