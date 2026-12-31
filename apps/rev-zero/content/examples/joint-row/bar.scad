// A bar that hangs from its origin, with a round head.
$fn = 48;
sphere(r = 7);
hull() {
  translate([0, 0, -8]) cylinder(r = 5, h = 2);
  translate([0, 0, -96]) cylinder(r = 7, h = 88);
}
translate([0, 0, -6]) cylinder(r = 4, h = 6);
