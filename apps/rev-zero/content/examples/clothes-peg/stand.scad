// A foot with two posts that hold the line at 80 mm.
$fn = 48;
hull() for (x = [-24, 24], y = [-84, 84]) translate([x, y, 0]) { cylinder(h = 8, r = 8); translate([0, 0, 9]) cylinder(h = 1, r = 7); }
for (y = [-78, 78]) translate([0, y, 0]) {
    cylinder(h = 88, d = 12);
    translate([0, 0, 88]) sphere(d = 15);
}
