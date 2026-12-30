include <sizes.scad>

difference() {
    union() {
        cylinder(r = round, h = tall);
        // The handle.
        translate([round - 2, 0, tall / 2]) rotate([90, 0, 0]) scale([0.75, 1, 1])
            rotate_extrude($fn = 64) translate([28, 0]) circle(r = 5, $fn = 32);
    }
    translate([0, 0, wall + 2]) cylinder(r = round - wall, h = tall);
}
