include <sizes.scad>

// Lies closed on the box, with the hinge along X at the back.
difference() {
    slab(lid);
    translate([0, 0, lid - 3]) slab(lid, 16);
    rotate([0, 90, 0]) cylinder(h = 62, d = 9, center = true, $fn = 48);
}
