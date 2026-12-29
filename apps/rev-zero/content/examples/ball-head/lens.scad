// The front glass, in the barrel.
$fn = 96;

translate([0, -44, 34]) rotate([90, 0, 0]) intersection() {
    cylinder(h = 6, d = 44);
    translate([0, 0, -56]) sphere(r = 60);
}
