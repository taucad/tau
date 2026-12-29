// The edge of a quay, of three stones.
$fn = 24;
for (y = [-1, 0, 1]) translate([-15, y * 54, 0]) hull() for (x = [-108, 108], a = [-23, 23]) translate([x, a, 0]) {
    cylinder(h = 38, r = 3.6);
    cylinder(h = 40, r = 2.2);
}
