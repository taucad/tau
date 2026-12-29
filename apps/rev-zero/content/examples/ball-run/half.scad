// Half a ball. Two of them in two woods show how it spins.
radius = 14;
/* [Hidden] */
$fn = 96;

intersection() {
    sphere(radius);
    translate([0, -radius, -radius]) cube([radius, 2 * radius, 2 * radius]);
}
