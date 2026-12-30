/* [Hidden] */
$fn = 32;

rotate([90, 0, 0]) translate([0, 0, 11.5]) cylinder(d = 3, h = 14.3);
translate([0, -25.8, 0]) {
    sphere(d = 3);
    cylinder(d = 3, h = 8);
    translate([0, 0, 8]) sphere(d = 3);
}
