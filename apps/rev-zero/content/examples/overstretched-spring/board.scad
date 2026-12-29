// The board and its foot.
$fn = 48;
translate([-45, -6, 0]) hull() for (x = [6, 84], z = [6, 284]) translate([x, 0, z]) rotate([-90, 0, 0]) cylinder(h = 12, r = 6);
hull() for (x = [-54, 54], y = [-52, 30]) translate([x, y, 0]) { cylinder(h = 10, r = 8); cylinder(h = 12, r = 6); }
