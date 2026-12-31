// A flat puck of 60 mm that weighs about 100 g.
$fn = 64;
difference() {
  hull() {
    cylinder(r = 29, h = 26);
    translate([0, 0, 1]) cylinder(r = 30, h = 24);
  }
  translate([0, 0, 25]) cylinder(r = 24, h = 2);
}
