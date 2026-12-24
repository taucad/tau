// A steel pin along X, with a head at each end. `length` is what fits between the heads.
module pin(length, thick) {
    rotate([0, 90, 0]) {
        cylinder(h = length + 2, d = thick, center = true, $fn = 48);
        for (side = [-1, 1]) translate([0, 0, side * (length / 2 + 1)])
            cylinder(h = 2, d = thick + 5, center = true, $fn = 48);
    }
}
