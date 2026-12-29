// Two wheels with a groove for the rope, on their pins.
$fn = 64;
for (x = [-24, 24]) translate([x, 0, 0]) rotate([90, 0, 0]) {
    rotate_extrude() polygon([[0, -3], [13, -3], [13, -2.4], [10.6, -1], [10.6, 1], [13, 2.4], [13, 3], [0, 3]]);
    cylinder(h = 13, d = 5, center = true);
}
