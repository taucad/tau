// The socket. The ball's centre is 40 mm above the origin, and the rim closes over it.
ball = 30;
$fn = 96;

difference() {
    union() {
        cylinder(h = 6, d = 60);
        translate([0, 0, 6]) cylinder(h = 5, d1 = 60, d2 = 44);
        cylinder(h = 47, d = 44);
        // The rim, 9 mm above the ball's centre.
        translate([0, 0, 47]) cylinder(h = 2, d1 = 44, d2 = 40);
    }
    translate([0, 0, 40]) sphere(d = ball + 0.3);
    translate([0, 0, 40]) cylinder(h = 20, r = 12);
}
// The knob that clamps the ball.
translate([21, 0, 30]) rotate([0, 90, 0]) cylinder(h = 8, d = 8);
translate([28, 0, 30]) rotate([0, 90, 0]) for (turn = [0:30:150]) rotate([0, 0, turn]) translate([-9, -2.6, 0]) cube([18, 5.2, 10]);
