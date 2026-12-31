// A foot, and a gear box with the generator in it. The board stands beside it on four studs.
$fn = 64;
hull() for (x = [-85, 85], y = [-40, 40]) translate([x, y, 0]) { cylinder(r = 10, h = 9); cylinder(r = 8, h = 11); }
translate([-45, 10, 11]) difference() {
  union() {
    translate([-26, -20, 0]) cube([52, 40, 56]);
    translate([0, 20, 56]) rotate([90, 0, 0]) cylinder(r = 26, h = 40);
  }
}
for (x = [21, 65], y = [-13, 13]) translate([x, y, 11]) cylinder(r = 3, h = 6);
