// The arm, upright, with the cup at its end. The origin is on the axle.
$fn = 48;
difference() {
    union() {
        rotate([0, 90, 0]) cylinder(h = 10, d = 20, center = true);
        rotate([90, 0, 0]) cylinder(h = 24, d = 14, center = true);
        translate([-5, -6.5, 0]) cube([10, 13, 160]);
        translate([-5, 0, 160]) rotate([0, 90, 0]) cylinder(h = 18, d = 36);
    }
    translate([20.4, 0, 160]) sphere(r = 14.4);
    rotate([90, 0, 0]) cylinder(h = 30, d = 7.2, center = true);
}
