// A block that shares oil between two hoses. studies/ asks what pressure it costs.
long = 60;      // [50:5:90]
wide = 44;      // [36:2:60]
tall = 20;      // [16:1:30]
in = 12;        // [8:1:14]
out = 8;        // [6:1:12]
apart = 24;     // [16:1:36]

difference() {
    translate([0, -wide / 2, -tall / 2]) cube([long, wide, tall]);
    // In at the left, as far as the bore that runs across.
    translate([-1, 0, 0]) rotate([0, 90, 0]) cylinder(h = long / 2 + 1, d = in, $fn = 64);
    hull() for (side = [-1, 1]) translate([long / 2, side * apart / 2, 0]) sphere(d = in, $fn = 64);
    for (side = [-1, 1]) translate([long / 2, side * apart / 2, 0]) rotate([0, 90, 0]) cylinder(h = long / 2 + 1, d = out, $fn = 64);
}
