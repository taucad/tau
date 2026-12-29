// The screw with the saddle that carries the load. Its thread rises 4 mm for each turn.
include <BOSL2/std.scad>
include <BOSL2/threading.scad>

$fn = 40;

trapezoidal_threaded_rod(d = 16, l = 94, pitch = 4, anchor = BOTTOM);
translate([0, 0, 93]) cylinder(h = 5, d1 = 16, d2 = 44);
translate([0, 0, 98]) cylinder(h = 6, d = 44);
