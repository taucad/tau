// The arm that the spring hangs from. The origin is on the board.
$fn = 48;
rotate([90, 0, 0]) { cylinder(h = 3, d = 22); cylinder(h = 17, d = 8); translate([0, 0, 17]) sphere(d = 8); }
translate([0, -13, -5]) cylinder(h = 5, d = 12);
