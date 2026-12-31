// A flat link from its origin along X, with an eye at each end.
length = 60; // [15:1:80]
handle = 0; // [0:1:1]
$fn = 40;
translate([0, 2, 0]) rotate([90, 0, 0]) difference() {
  hull() {
    cylinder(r = 5, h = 4);
    translate([length, 0, 0]) cylinder(r = 5, h = 4);
  }
  for (x = [0, length]) translate([x, 0, -1]) cylinder(r = 2.5, h = 6);
}
// The pin at its far end, and what a finger takes hold of.
if (handle > 0) translate([length, 2, 0]) rotate([90, 0, 0]) cylinder(r = 2.3, h = 16);
