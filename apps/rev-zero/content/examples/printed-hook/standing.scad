include <hook.scad>

// Turned so that it stands on its plate, and the layers lie across the arm.
translate([0, wide, 0]) rotate([90, 0, 0]) mirror([1, 0, 0]) rotate([0, 0, 90]) hook();
