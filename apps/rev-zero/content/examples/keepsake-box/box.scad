include <sizes.scad>

difference() {
    slab(tall);
    translate([0, 0, 6]) slab(tall, wall);
    // Room for the barrel of the hinge.
    translate([0, 0, tall]) rotate([0, 90, 0]) cylinder(h = 62, d = 9, center = true, $fn = 48);
}
