// A plug-in supply with a red and a black lead. It lies on the table behind the ends of its leads, which open towards -Y. The
// middle between those two ends is at the origin, on the table.
/* [Hidden] */
$fn = 32;
module lead(x, colour) {
  color(colour) {
    translate([x, 14, 1.3]) rotate([-90, 0, 0]) cylinder(d = 1.6, h = 26);
    hull() {
      translate([x, 39, 1.3]) sphere(d = 1.6);
      translate([x / 3, 52, 6]) sphere(d = 1.6);
    }
  }
  color("#1c1d1f") translate([x - 1.27, 0, 0.03]) cube([2.54, 14, 2.54]);
}
lead(-5.08, "#b3121d");
lead(5.08, "#17181a");
color("#232427") {
  translate([0, 50, 6]) rotate([-90, 0, 0]) cylinder(d1 = 6, d2 = 9, h = 12);
  hull() {
    translate([-20, 60, 0]) cube([40, 58, 26]);
    translate([-22, 62, 2]) cube([44, 54, 22]);
  }
}
