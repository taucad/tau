// The foot. The tendons run down into it.
$fn = 96;

difference() {
    hull() {
        cylinder(h = 2, d = 118);
        translate([0, 0, 2]) cylinder(h = 6, d = 116);
        translate([0, 0, 13]) cylinder(h = 1, d = 100);
    }
    translate([0, 0, 13]) scale([1, 0.8, 1]) cylinder(h = 4, d = 78);
}
