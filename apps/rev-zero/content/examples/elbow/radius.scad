include <shape.scad>

// The bone of the forearm on the side of the thumb. The biceps pulls on the knob below its head. The origin is the elbow.
$fn = 36;

difference() {
    union() {
        translate([12, 0, 0]) skin([[11.5, 10.5, 10.5, 0], [19, 10.5, 10.5, 0], [24, 7, 7, 0], [36, 6.5, 6.5, 0], [60, 7, 7, 0], [120, 7.5, 6.5, 2], [190, 8.5, 7, 1], [225, 14, 9.5, 0], [246, 16.5, 10.5, 0], [250, 15, 9, 0]]);
        translate([12, -4, 45]) scale([0.8, 0.7, 1.4]) sphere(d = 14);
    }
    translate([12, 0, 0]) sphere(d = 24);
}
