// Points up at 0. The origin is where it turns.
$fn = 32;
rotate([90, 0, 0]) {
    linear_extrude(0.8) polygon([[-1.4, -7], [1.4, -7], [0.35, 25], [-0.35, 25]]);
    cylinder(h = 2.2, d = 6);
}
