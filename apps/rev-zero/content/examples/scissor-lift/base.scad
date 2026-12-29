// The base. The rollers run on its top, 10 mm above the origin, under two rails that keep them down. The first pin is 16 mm
// above the origin.
$fn = 40;

translate([-20, -60, 0]) cube([225, 120, 10]);
for (side = [-1, 1]) hull() {
    translate([0, side * 50 - 3, 16]) rotate([-90, 0, 0]) cylinder(h = 6, d = 12);
    translate([-10, side * 50 - 3, 8]) cube([20, 6, 2]);
}
translate([0, -53, 16]) rotate([-90, 0, 0]) cylinder(h = 106, d = 6);
for (side = [-1, 1]) {
    translate([75, side * 57.5 - 2.5, 9]) cube([130, 5, 16.2]);
    translate([75, side * 53 - 7, 22.2]) cube([130, 14, 3]);
}
