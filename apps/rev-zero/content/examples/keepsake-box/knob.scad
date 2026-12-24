include <sizes.scad>

// On the front of the lid.
translate([0, -deep, lid / 2]) rotate([90, 0, 0]) rotate_extrude($fn = 64)
    polygon([[0, 0], [3, 0], [3, 4], [6.5, 6], [6.5, 9], [5, 10.5], [0, 10.5]]);
