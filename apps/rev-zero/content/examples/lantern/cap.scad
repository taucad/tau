// The cap, with a ring to carry it by.
/* [Hidden] */
$fn = 72;

rotate_extrude() polygon([[0, 0], [33, 0], [34, 1], [34, 5], [30, 9], [8, 13], [0, 13]]);
translate([0, 0, -3]) cylinder(h = 3.1, d = 44);
color("DarkGoldenrod") translate([0, 0, 24]) rotate([90, 0, 0]) rotate_extrude() translate([12.5, 0]) circle(d = 3.6, $fn = 24);
