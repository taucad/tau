// A round coin with a raised edge. A coin of two metals is a ring and a core.
dip = 0.15;

module ring(d, thick, rim, core) {
  difference() {
    union() {
      cylinder(d = d - 0.3, h = thick, $fn = 128);
      translate([0, 0, 0.15]) cylinder(d = d, h = thick - 0.3, $fn = 128);
    }
    translate([0, 0, thick - dip]) cylinder(d = d - 2 * rim, h = 1, $fn = 128);
    translate([0, 0, dip - 1]) cylinder(d = d - 2 * rim, h = 1, $fn = 128);
    if (core > 0) translate([0, 0, -1]) cylinder(d = core, h = thick + 2, $fn = 128);
  }
}
module core(d, thick) { translate([0, 0, dip]) cylinder(d = d, h = thick - 2 * dip, $fn = 128); }
