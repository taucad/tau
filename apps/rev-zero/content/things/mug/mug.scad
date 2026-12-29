// A mug for 330 ml: 95 mm high and 83 mm across, without its handle.
/* [Hidden] */
$fn = 96;
h = 95;
r = 41.5;
wall = 4.6;

module handle() {
  // Closed towards the mug, whose wall it runs into.
  translate([r - 2, 0, h / 2]) rotate([90, 0, 0]) rotate([0, 0, -90]) rotate_extrude(angle = 180, $fn = 72)
    translate([25, 0]) scale([0.62, 1]) circle(d = 13, $fn = 32);
}

color("#f1efe9") {
  rotate_extrude() difference() {
    union() {
      translate([0, 2]) offset(2) offset(-2) translate([0, -2]) square([r, h]);
      square([r - 2, h - 2]);
      translate([0, h - wall]) square([r - wall / 2, wall / 2]);
    }
    offset(5) translate([0, wall + 7]) square([r - wall - 5, h]);
    translate([-1, -1]) square([r - 6, 2.2]);
    translate([-10, -1]) square([10, h + 9]);
  }
  difference() {
    handle();
    translate([0, 0, wall]) cylinder(r = r - wall / 2, h = h);
  }
}
