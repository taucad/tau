// A wheel with a groove. The cable runs at a radius of 20 mm.
$fn = 96;
rotate([90, 0, 0]) translate([0, 0, -4]) difference() {
  union() {
    cylinder(r1 = 23, r2 = 19, h = 4);
    translate([0, 0, 4]) cylinder(r1 = 19, r2 = 23, h = 4);
  }
  translate([0, 0, -1]) cylinder(r = 3.2, h = 10);
  for (a = [0:72:288]) rotate(a) translate([11.5, 0, -1]) cylinder(r = 3.6, h = 10);
}
