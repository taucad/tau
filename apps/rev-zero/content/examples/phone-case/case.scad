// A hard case: a tray with a clip along the middle of each long side. The origin is the back of the phone.
include <sizes.scad>
wall = 1.2; // [0.8:0.1:2]
clip_reach = 0.8; // [0.3:0.1:1.2]
clip_length = 60; // [20:5:100]
top = phone_depth + gap;
union() {
    difference() {
        translate([0, 0, -gap - wall]) linear_extrude(top + gap + wall) outline(gap + wall);
        translate([0, 0, -gap]) linear_extrude(top + gap + 1) outline(gap);
        // the camera, the plug and the buttons
        translate([-22, 55, -5]) cylinder(d = 22, h = 10, $fn = 48);
        translate([0, -phone_length / 2, phone_depth / 2]) cube([14, 8, 5], center = true);
    }
    for (side = [-1, 1]) scale([side, 1, 1])
        translate([phone_width / 2 - clip_reach, -clip_length / 2, top - 0.01]) cube([clip_reach + gap + wall, clip_length, wall]);
}
