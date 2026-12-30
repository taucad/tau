// The chest. The origin is in the middle of its bottom.
// Thickness of the boards (mm)
board = 16; // [12:1:22]
/* [Hidden] */
size = [420, 300, 212];

difference() {
    translate([-size.x / 2, -size.y / 2, 8]) cube(size);
    translate([-size.x / 2 + board, -size.y / 2 + board, 8 + board]) cube([size.x - 2 * board, size.y - 2 * board, size.z]);
    // Handles.
    for (side = [-1, 1]) translate([side * size.x / 2, 0, 160]) rotate([0, 90, 0]) hull()
        for (y = [-35, 35]) translate([0, y, -30]) cylinder(h = 60, d = 26, $fn = 48);
    // Room for the hinges.
    for (side = [-1, 1]) translate([side * 140 - 30.5, 150, 220]) rotate([0, 90, 0]) cylinder(h = 61, d = 12.6, $fn = 48);
}
for (x = [-1, 1], y = [-1, 1]) translate([x * 185 - 20, y * 125 - 20, 0]) cube([40, 40, 9]);
