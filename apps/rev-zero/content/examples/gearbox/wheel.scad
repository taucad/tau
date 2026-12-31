// The big wheel.
include <gear.scad>

// Hole for the shaft, with its play (mm)
bore = 6.2; // [4:0.1:9]

$fn = 40;

gear(teeth = 28, bore = bore);
