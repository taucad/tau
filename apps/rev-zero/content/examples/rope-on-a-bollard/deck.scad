// What is of plain wood: the bow with the post for the rope, and two benches.
$fn = 48;
translate([0, 0, 24]) hull() { translate([-8, 0, 0]) cylinder(h = 4, r = 2); translate([14, 0, 0]) cylinder(h = 4, d = 40); }
translate([0, 0, 27]) cylinder(h = 26, d = 8);
translate([0, 0, 52]) cylinder(h = 4, d1 = 8, d2 = 12);
for (seat = [[48, 41], [80, 38]]) translate([seat[0], -seat[1] / 2, 20]) cube([11, seat[1], 4]);
