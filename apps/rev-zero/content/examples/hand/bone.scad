include <shape.scad>

// A bone of the palm, a finger or the thumb. The origin is the middle of the joint it turns on, and the next joint is
// `length` further along Z.
length = 40;
// How thick the joint at its far end is, and how far to the front of the joint's middle the bone sits there.
head = 7.6;
drop = 1.2;
width = 10;
// The end it begins with, and the round end of the bone before, which it sits on. 0 when it is held fast.
foot = 12.5;
socket = 0;
socket_drop = 0;
/* [Hidden] */
$fn = 28;

begin = socket > 0 ? socket * 0.36 : 0;
difference() {
    union() {
        shaft(begin, length - head * 0.25, foot / 2, foot * 0.41, width * 0.31, width * 0.29, width * 0.42, head * 0.42, -drop);
        translate([0, -drop, length]) condyles(width, head);
    }
    if (socket > 0) translate([0, -socket_drop, 0]) rotate([0, 90, 0]) cylinder(h = 40, d = socket + 1.2, center = true, $fn = 48);
}
