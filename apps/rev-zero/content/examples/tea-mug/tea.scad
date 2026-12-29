include <sizes.scad>

// It reaches a tenth of a millimetre into the glass, so that the two never share a face.
translate([0, 0, wall + 1.9]) cylinder(r = round - wall + 0.1, h = full - wall - 1.9);
