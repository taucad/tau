// The barrel, along X.
$fn = 48;
for (part = [-1:1]) translate([part * 20, 0, 0]) rotate([0, 90, 0]) cylinder(h = 19.6, d = 7, center = true);
rotate([0, 90, 0]) cylinder(h = 60, d = 4, center = true);
