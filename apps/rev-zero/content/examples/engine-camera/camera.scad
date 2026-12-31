// It looks along y.
$fn = 64;
translate([-17, -14, 0]) linear_extrude(38) offset(r = 3) offset(delta = -3) square([34, 30]);
translate([0, -13, 20]) rotate([90, 0, 0]) difference() {
    cylinder(d = 26, h = 16);
    translate([0, 0, 13]) cylinder(d1 = 14, d2 = 22, h = 4);
}
