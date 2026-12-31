// The two screws, where they go through the frame.
include <BOSL2/std.scad>
include <BOSL2/screws.scad>

// Length of the screws (mm)
length = 25; // [16:1:40]
/* [Hidden] */
$fn = 32;

// Through the wall plate, with its head in the recess.
translate([5, 0, -80]) rotate([0, 90, 0]) screw("M5", head = "socket", length = length, anchor = "head_bot", orient = UP);
// Up into the shelf, from below.
translate([100, 0, -9.5]) rotate([180, 0, 0]) screw("M5", head = "socket", length = length, anchor = "head_bot", orient = UP);
