// The round body, without the weight in its bottom.
radius = 40;
weight = 14;
/* [Hidden] */
$fn = 128;

difference() {
    translate([0, 0, radius]) sphere(radius);
    translate([-radius, -radius, -1]) cube([2 * radius, 2 * radius, weight + 1]);
}
