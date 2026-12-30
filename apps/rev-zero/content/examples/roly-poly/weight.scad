// What pulls it upright again: the lowest slice of the round body.
radius = 40;
weight = 14;
/* [Hidden] */
$fn = 128;

intersection() {
    translate([0, 0, radius]) sphere(radius);
    translate([-radius, -radius, -1]) cube([2 * radius, 2 * radius, weight + 1]);
}
