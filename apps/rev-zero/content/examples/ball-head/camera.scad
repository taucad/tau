// The camera's body. The origin is in the middle of its bottom.
$fn = 48;

module slab(size, r) {
    hull() for (x = [-1, 1], y = [-1, 1]) translate([x * (size.x / 2 - r), y * (size.y / 2 - r), 0]) cylinder(h = size.z, r = r);
}
slab([110, 36, 66], 8);
translate([0, 0, 60]) hull() {
    slab([44, 32, 6], 6);
    translate([0, 0, 14]) slab([30, 26, 1], 6);
}
translate([-41, 0, 60]) cylinder(h = 11, d = 16);
translate([40, 0, 60]) cylinder(h = 10, d = 22);
// The barrel of the lens.
translate([0, -16, 34]) rotate([90, 0, 0]) difference() {
    cylinder(h = 34, d = 54);
    translate([0, 0, 28]) cylinder(h = 10, d = 44);
}
