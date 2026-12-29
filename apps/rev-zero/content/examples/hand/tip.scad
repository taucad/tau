include <shape.scad>

// The last bone of a finger, which carries the nail. The origin is the middle of the joint it turns on.
length = 16;
foot = 7.6;
socket = 5.6;
socket_drop = 0.7;
/* [Hidden] */
$fn = 28;

begin = socket * 0.36;
difference() {
    union() {
        shaft(begin, length - 4, foot / 2, foot * 0.38, foot * 0.24, foot * 0.21, foot * 0.31, foot * 0.17, -0.4);
        // The tuft under the nail.
        hull() {
            translate([0, -0.4, length - 4.2]) scale([foot * 0.3, foot * 0.17, 1]) sphere(r = 1);
            translate([0, -0.5, length - 2]) scale([foot * 0.37, foot * 0.16, 2]) sphere(r = 1);
        }
    }
    translate([0, -socket_drop, 0]) rotate([0, 90, 0]) cylinder(h = 30, d = socket + 1.2, center = true, $fn = 48);
}
