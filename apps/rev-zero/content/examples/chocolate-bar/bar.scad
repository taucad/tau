// Pieces in rows, with grooves between them where the bar is thinner.
rows = 4;      // [2:1:10]
across = 2;    // [1:1:5]
piece = 22;    // [12:1:30]
high = 10;     // [6:0.5:14]
floor = 5;     // [2:0.5:8] What is left under a groove.
groove = 3;    // [2:0.5:5] How wide a groove is at its foot, which is round.
$fn = 48;

difference() {
    cube([rows * piece, across * piece, high]);
    for (i = [1:rows - 1]) translate([i * piece, across * piece / 2, 0]) rotate([90, 0, 0]) cut(across * piece + 2);
    for (i = [1:across - 1]) translate([rows * piece / 2, i * piece, 0]) rotate([90, 0, 90]) cut(rows * piece + 2);
}

// Straight up from a round foot, a little wider at the top.
module cut(long) linear_extrude(long, center = true) hull() {
    translate([0, floor + groove / 2]) circle(d = groove);
    translate([-groove, high + 1]) square([2 * groove, 1]);
}
