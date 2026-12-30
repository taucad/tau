// The outline of the hook, on its side: the wall is at x = 0.
out = 60;      // [30:5:100]
high = 10;     // [6:1:16]
wide = 12;     // [6:1:20]
$fn = 64;

module hook() linear_extrude(wide) {
    translate([0, -20]) square([5, 50]);
    translate([4, 0]) square([out - 4, high]);
    translate([out - 6, 0]) square([6, high + 10]);
    // Round where it meets the plate.
    for (side = [0, 1]) translate([5, side * high]) mirror([0, 1 - side]) difference() {
        translate([-1, -1]) square(6);
        translate([5, 5]) circle(r = 5);
    }
}
