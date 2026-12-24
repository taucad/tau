include <sizes.scad>

// Places its children at the four corners the bolts share.
module at_bolts() {
    for (x = [-1, 1], y = [-1, 1])
        translate([x * bolt_spacing / 2, y * bolt_spacing / 2, 0]) children();
}

module rounded_plate(width, thickness, corner = 8) {
    linear_extrude(thickness) offset(r = corner) offset(delta = -corner) square(width, center = true);
}
