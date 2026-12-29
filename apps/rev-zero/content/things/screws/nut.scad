// A hexagon nut, as DIN 934 has it.
include <BOSL2/std.scad>
include <BOSL2/screws.scad>

// Size of its thread
size = 5; // [3, 4, 5, 6, 8]
/* [Hidden] */
$fn = 48;
sizes = [[3, 5.5, 2.4], [4, 7, 3.2], [5, 8, 4], [6, 10, 5], [8, 13, 6.5]];
of = sizes[search(size, sizes)[0]];

nut(str("M", size), nutwidth = of[1], thickness = of[2], anchor = BOTTOM);
