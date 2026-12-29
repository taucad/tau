// The platform. The origin is its pin, and the rollers run between its plate, 6 mm above that, and two rails under it.
$fn = 40;

translate([-20, -60, 6]) cube([225, 120, 6]);
for (side = [-1, 1]) hull() {
    translate([0, side * 50 - 3, 0]) rotate([-90, 0, 0]) cylinder(h = 6, d = 12);
    translate([-10, side * 50 - 3, 6]) cube([20, 6, 2]);
}
translate([0, -53, 0]) rotate([-90, 0, 0]) cylinder(h = 106, d = 6);
for (side = [-1, 1]) {
    translate([75, side * 57.5 - 2.5, -9.2]) cube([130, 5, 16.2]);
    translate([75, side * 53 - 7, -9.2]) cube([130, 14, 3]);
}
