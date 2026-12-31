// A knob with a flat front, so that one sees whether it twists.
$fn = 96;

difference() {
  hull() {
    sphere(r = 11);
    translate([0, 0, 9]) cylinder(r = 9, h = 4);
  }
  translate([0, 0, 15]) scale([1, 1, 0.35]) sphere(r = 8);
  translate([-20, -31, -20]) cube([40, 21.5, 50]);
}
