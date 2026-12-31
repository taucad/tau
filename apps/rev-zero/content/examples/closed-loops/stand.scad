// Three pairs of posts, each with the two pins that carry a linkage.
$fn = 40;
hull() for (x = [-62, 62], y = [-78, 84]) translate([x, y, 0]) { cylinder(r = 8, h = 7); cylinder(r = 6, h = 9); }
for (y = [-60, 0, 60], x = [-30, 30]) translate([x, y, 0]) {
  hull() {
    translate([-7, 3, 0]) cube([14, 8, 1]);
    translate([0, 11, 42]) rotate([90, 0, 0]) cylinder(r = 6, h = 8);
  }
  translate([0, 4, 42]) rotate([90, 0, 0]) cylinder(r = 2.4, h = 8.4);
}
