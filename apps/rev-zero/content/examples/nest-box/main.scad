// A nest box for tits on a pole. studies/ asks how hard a storm pushes on it.
wide = 150;     // [120:10:200]
deep = 160;     // [120:10:200]
tall = 250;     // [200:10:320]
wall = 18;      // [12:1:24]
hole = 32;      // [26:1:45]
slope = 40;     // [20:5:70]

// The wind comes along Y, onto the front with the hole.
difference() {
    outside(wide, deep, tall);
    translate([wall, wall, wall]) outside(wide - 2 * wall, deep - 2 * wall, tall - 2 * wall);
    translate([wide / 2, -1, tall * 0.62]) rotate([-90, 0, 0]) cylinder(h = wall + 2, d = hole, $fn = 48);
}

// Higher at the back, so that rain runs off to the front.
module outside(x, y, z) {
    rotate([90, 0, 90]) linear_extrude(x) polygon([[0, 0], [y, 0], [y, z + slope], [0, z]]);
}
