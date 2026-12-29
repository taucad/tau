// A key, hanging from the ring. The origin is where the ring goes through its bow.
$fn = 48;

translate([0, 1.2, 0]) rotate([90, 0, 0]) linear_extrude(2.4) {
    difference() {
        translate([0, -6]) circle(d = 22);
        circle(d = 6);
    }
    translate([-4, -50]) square([8, 35]);
    for (step = [0:3]) translate([3.9, -48 + step * 6]) square([2 + step % 2 * 1.5, 3.4]);
}
