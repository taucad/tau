// A platter with a rim and a mark that shows how far it has turned.
$fn = 96;
difference() {
  union() {
    cylinder(r = 66, h = 7);
    translate([0, 0, 7]) cylinder(r1 = 66, r2 = 64, h = 2);
  }
  for (r = [18:6:54]) translate([0, 0, 8.4]) difference() { cylinder(r = r, h = 2); translate([0, 0, -1]) cylinder(r = r - 1.5, h = 4); }
  // The mark.
  translate([0, -60, 6]) cylinder(r = 3.5, h = 5);
}
cylinder(r = 3, h = 16);
