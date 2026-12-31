// 26 mm across, with 30 mm between the middles of its ends.
$fn = 128;
rotate([90, 0, 0]) {
  cylinder(r = 13, h = 30, center = true);
  for (z = [-15, 15]) translate([0, 0, z]) sphere(r = 13);
}
