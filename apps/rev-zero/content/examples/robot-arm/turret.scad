// Turns on the foot and carries the shoulder. The origin is on the turning axis, at its bottom.
$fn = 72;

difference() {
    union() {
        cylinder(h = 8, d = 64);
        for (side = [-1, 1]) hull() {
            translate([side * 16 - 4, 0, 46]) rotate([0, 90, 0]) cylinder(h = 8, d = 26);
            translate([side * 16 - 4, -20, 7]) cube([8, 40, 1]);
        }
    }
    translate([-30, 0, 46]) rotate([0, 90, 0]) cylinder(h = 60, d = 8.4);
}
