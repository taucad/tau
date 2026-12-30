// An open channel on two feet. The spring behind the plunger is under its hood.
/* [Hidden] */
$fn = 64;

difference() {
    union() {
        translate([-110, -16, 22]) cube([150, 32, 18]);
        translate([-110, -16, 22]) cube([48, 32, 36]);
        for (x = [-104, 14]) translate([x, -24, 0]) cube([20, 48, 24]);
    }
    translate([-104, 0, 40]) rotate([0, 90, 0]) cylinder(r = 10.4, h = 160);
}
