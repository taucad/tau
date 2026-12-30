include <sizes.scad>

// The knob is glass too, and stays cool at its top.
cylinder(h = thick, d = across);
cylinder(h = thick + 14, d = 14);
translate([0, 0, thick + 10]) cylinder(h = 8, d = 26);
