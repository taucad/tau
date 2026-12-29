// The board, lying flat. Its hinge is at the origin, under its right end.
length = 290;
width = 146;
thick = 10;
/* [Hidden] */
$fn = 48;

translate([-length, -width / 2, -thick / 2]) cube([length, width, thick]);
rotate([90, 0, 0]) cylinder(d = 5.6, h = width + 22, center = true);
