// The foot. The board is hinged to its right end, and what slides off is caught behind the hinge.
length = 300;
width = 170;
/* [Hidden] */
$fn = 48;

difference() {
    translate([-length, -width / 2, -28]) cube([length + 70, width, 10]);
    translate([-length + 30, -width / 2 + 30, -30]) cube([length - 60, width - 60, 20]);
}
// The hinge blocks, beside the board.
for (side = [-1, 1]) translate([0, side * (width / 2 - 6), 0]) rotate([90, 0, 0]) difference() {
    union() {
        cylinder(d = 20, h = 10, center = true);
        translate([-10, -20, -5]) cube([20, 20, 10]);
    }
    cylinder(d = 6, h = 12, center = true);
}
translate([62, -width / 2, -20]) cube([8, width, 24]);
