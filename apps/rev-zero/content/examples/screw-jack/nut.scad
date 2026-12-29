// The nut with its four handles. It turns on top of the stand.
$fn = 64;

difference() {
    union() {
        cylinder(h = 16, d = 34);
        for (turn = [0:90:270]) rotate([0, 0, turn]) translate([14, 0, 8]) rotate([0, 90, 0]) {
            cylinder(h = 38, d = 7);
            translate([0, 0, 38]) sphere(d = 11);
        }
    }
    translate([0, 0, -1]) cylinder(h = 20, d = 16.4);
}
