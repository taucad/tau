// A phone of a common size, with rounded edges.
include <sizes.scad>
steps = 6;
function inset(a) = edge * (1 - sin(a));
module layer(a, z) {
    translate([0, 0, z]) linear_extrude(0.001) outline(-inset(a));
}
hull() for (i = [0:steps]) {
    a = 90 * i / steps;
    layer(a, edge * (1 - cos(a)));
    layer(a, phone_depth - edge * (1 - cos(a)) - 0.001);
}
