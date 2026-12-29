// A new pencil with six sides, 173 mm long and 7.5 mm over its corners. It lies on one side.
/* [Hidden] */
long = 173;
wide = 7.5;
point = 20;

module cone() { cylinder(d1 = 0.6, d2 = 0.6 + (wide + 0.4 - 0.6), h = point, $fn = 64); }
module whole() { rotate(0) cylinder(d = wide, h = long, $fn = 6); }

translate([-long / 2, 0, wide * cos(30) / 2]) rotate([0, 90, 0]) rotate(90) {
  color("#2f6b46") difference() {
    translate([0, 0, 17]) cylinder(d = wide, h = long - 17, $fn = 6);
    cylinder(d = 2, h = long + 1, $fn = 32);
    difference() {
      cylinder(d = 20, h = point + 1, $fn = 32);
      cone();
      translate([0, 0, point]) cylinder(d = 20, h = 2);
    }
  }
  color("#d3ab78") difference() {
    intersection() {
      cone();
      cylinder(d = wide, h = 17, $fn = 6);
    }
    cylinder(d = 2, h = 18, $fn = 32);
  }
  color("#26272a") intersection() {
    cylinder(d = 2, h = long, $fn = 32);
    union() {
      cone();
      translate([0, 0, point]) cylinder(d = 20, h = long);
    }
  }
}
