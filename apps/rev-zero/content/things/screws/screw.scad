// A screw with a round head and a hexagon socket, as ISO 4762 has it. It stands on its head.
include <BOSL2/std.scad>
include <BOSL2/screws.scad>

// Size of its thread
size = 5; // [3, 4, 5, 6, 8]
// Length without the head
length = 20; // [10:5:50]
/* [Hidden] */
$fn = 48;

up(size) screw(str("M", size), head = "socket", drive = "hex", length = length, anchor = "head_bot", orient = DOWN);
