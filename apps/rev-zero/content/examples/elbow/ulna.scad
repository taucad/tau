include <shape.scad>

// The bone of the forearm on the side of the little finger, which hooks round the upper arm. The origin is the elbow.
$fn = 36;

difference() {
    union() {
        // The tip of the elbow, behind the joint.
        hull() {
            translate([-8, 15, -8]) scale([1.1, 0.8, 1]) sphere(d = 17);
            translate([-8, 10, 14]) scale([1.1, 1, 1]) sphere(d = 22);
        }
        hull() {
            translate([-8, 10, 14]) sphere(d = 20);
            translate([-8, -9, 17]) scale([1.1, 0.8, 0.8]) sphere(d = 12);
            translate([-8, 2, 34]) sphere(d = 17);
        }
        translate([-8, 0, 0]) skin([[28, 9, 9, 3], [50, 7.5, 8, 2], [100, 6.5, 7, 1], [160, 6, 6, 0], [215, 5, 5, 0], [238, 7, 7, 0], [244, 6.5, 6.5, 0]]);
    }
    translate([-8, 0, 0]) rotate([0, 90, 0]) cylinder(h = 60, d = 28.4, center = true, $fn = 64);
}
