// A combination spanner for a 13 mm nut: 160 mm long, its jaw 30 mm wide and 5.3 mm thick, its ring 19.1 mm across and
// 8.5 mm thick. It lies flat.
/* [Hidden] */
$fn = 96;
nut = 13;
long = 160;
jaw = [30, 5.3];
ring = [19.1, 8.5];
left = -long / 2 + 12.18;
right = long / 2 - ring[0] / 2;

module six(across, turn = 0) { rotate(turn) circle(d = across / cos(30), $fn = 6); }

union() {
  // The jaw, open at an angle of 15° to the shaft.
  linear_extrude(jaw[1]) translate([left, 0]) difference() {
    circle(d = jaw[0]);
    rotate(15) {
      translate([1, 0]) six(nut, 30);
      translate([-jaw[0], -nut / 2]) square([jaw[0], nut]);
      translate([-jaw[0] - 9.5, -jaw[0]]) square([jaw[0], 2 * jaw[0]]);
    }
  }
  // The shaft, with a channel on both sides.
  difference() {
    linear_extrude(jaw[1]) hull() {
      translate([left + 14, 0]) circle(d = 12);
      translate([right - 9, 0]) circle(d = 8.5);
    }
    for (z = [-1, jaw[1] - 1.6]) translate([0, 0, z]) linear_extrude(2.6) hull() {
      translate([left + 24, 0]) circle(d = 7.5);
      translate([right - 18, 0]) circle(d = 5);
    }
    translate([left, 0, -1]) cylinder(d = jaw[0] - 1, h = 20);
    translate([right, 0, -1]) cylinder(d = ring[0] - 1, h = 20);
  }
  // The ring, with twelve corners.
  translate([right, 0, 0]) linear_extrude(ring[1]) difference() {
    circle(d = ring[0]);
    six(nut + 0.2);
    six(nut + 0.2, 30);
  }
}
