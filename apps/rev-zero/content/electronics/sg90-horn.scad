// The arm that is pressed on the shaft of a servo of the SG90 kind. The shaft is at the origin, and the arm points along X.
// Copies differ, so its sizes are as such an arm looks and not from a sheet.
/* [Hidden] */
$fn = 32;
color("#f4f4f2") difference() {
  union() {
    cylinder(d = 7, h = 3.4);
    translate([0, 0, 1.9]) linear_extrude(1.5) hull() { circle(d = 6); translate([16, 0]) circle(d = 4); }
  }
  translate([0, 0, -1]) cylinder(d = 4.7, h = 2.95);
  for (x = [6, 8, 10, 12, 14, 16]) translate([x, 0, -1]) cylinder(d = 1, h = 6);
}
