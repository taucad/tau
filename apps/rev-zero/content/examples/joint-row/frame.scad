// Two posts and a rail that the bars hang under.
$fn = 48;
hull() for (x = [-140, 140], y = [-45, 45]) translate([x, y, 0]) { cylinder(r = 10, h = 10); cylinder(r = 8, h = 12); }
for (x = [-138, 138]) translate([x - 7, -9, 10]) cube([14, 18, 160]);
translate([-145, -9, 156]) cube([290, 18, 14]);
