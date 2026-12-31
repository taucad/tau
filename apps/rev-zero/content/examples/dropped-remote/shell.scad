// Open at the top. The board lies on a ledge at each end, 9 mm above the table.
long = 150;    // [110:1:200]
wide = 46;     // [40:1:70]
tall = 17;     // [14:1:25]
wall = 2;      // [1.2:0.2:4]
ledge = 8;     // [5:1:20]
$fn = 64;

module outline(less) {
    offset(r = 14 - less) square([long - 28, wide - 28], center = true);
}

difference() {
    hull() {
        translate([0, 0, 4]) linear_extrude(tall - 4) outline(0);
        linear_extrude(1) outline(4);
    }
    translate([0, 0, wall]) linear_extrude(tall) outline(wall);
}
for (side = [-1, 1]) intersection() {
    translate([0, 0, 1]) linear_extrude(8) outline(1);
    translate([side * (long / 2 - wall - ledge / 2) - (ledge + 2 * wall) / 2, -10, 0]) cube([ledge + 2 * wall, 20, 9]);
}
