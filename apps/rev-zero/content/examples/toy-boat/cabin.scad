// The cabin, which stands on the floor of the hull.
wall = 6;
$fn = 48;

translate([-52, -14, wall]) cube([34, 28, 34]);
translate([-55, -17, wall + 34]) cube([40, 34, 4]);
translate([-40, 0, wall + 38]) cylinder(r = 6, h = 16);
