// The wheel stands on its shaft at the origin. The knob is as heavy as the weight across from it.
$fn = 96;
rotate([90, 0, 0]) {
  difference() {
    cylinder(r = 48, h = 8);
    for (a = [45:90:315]) rotate(a) translate([26, 0, -1]) cylinder(r = 11, h = 10);
  }
  cylinder(r = 7, h = 12);
  translate([0, 0, -20]) cylinder(r = 4, h = 21);
  translate([38, 0, 7]) { cylinder(r = 4, h = 8); translate([0, 0, 5]) cylinder(r1 = 6, r2 = 7.5, h = 20); }
  translate([-38, 0, 7]) cylinder(r = 9, h = 12);
}
