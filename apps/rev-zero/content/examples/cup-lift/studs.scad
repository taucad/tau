// The four rubber studs that touch the cup, two to each side of its middle, so that it cannot roll between the fingers. The
// cup's axis is 30 mm away.
$fn = 40;

for (side = [-1, 1], up = [-1, 1]) translate([side * 16.43, -0.9, up * 7]) sphere(r = 5);
