// A pair of arms, 180 mm from the first pin at the origin to the last. `along` is 1 or -1. A lift has two kinds, `apart` from
// its middle, which stand beside each other so that they can cross.
// At each of the three places there is a pin of its own, a hole for the pin of another part, or an axle with rollers.
module arms(along, apart, first, middle, last) {
    $fn = 40;
    places = [[0, first], [along * 90, middle], [along * 180, last]];
    for (side = [-1, 1]) translate([0, side * apart + 2.5, 0]) rotate([90, 0, 0]) linear_extrude(5) difference() {
        hull() for (place = places) translate([place[0], 0]) circle(d = 11);
        for (place = places) if (place[1] == "hole") translate([place[0], 0]) circle(d = 6.4);
    }
    for (place = places) translate([place[0], 0, 0]) rotate([90, 0, 0]) {
        if (place[1] == "pin") cylinder(h = 2 * apart + 6, d = 6, center = true);
        // The rollers run in the rails, outside both kinds of arm.
        if (place[1] == "rollers") {
            cylinder(h = 101, d = 6, center = true);
            for (side = [-1, 1]) translate([0, 0, side * 50.5]) cylinder(h = 8, d = 12, center = true);
        }
    }
}
