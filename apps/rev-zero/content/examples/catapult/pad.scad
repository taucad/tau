// The leather on the bar, where the arm hits it.
$fn = 24;
hull() for (z = [-9, 9]) translate([-3.2, 0, z]) rotate([90, 0, 0]) cylinder(h = 44, d = 3, center = true);
translate([-3, -22, -9]) cube([3.4, 44, 18]);
