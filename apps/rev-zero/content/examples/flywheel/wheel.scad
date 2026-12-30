// One piece, turned: a flat wheel without a hole in it, which would double the stress.
wide = 200;    // [80:10:300]
thick = 12;    // [6:1:30]
shaft = 20;    // [10:1:40]
out = 40;      // [20:5:80] How far the shaft stands out below. Above it is half as long.
root = 5;      // [2:1:10] The radius where the shaft meets the wheel.
$fn = 192;

rotate_extrude() difference() {
    union() {
        translate([0, out]) square([wide / 2, thick]);
        square([shaft / 2, 1.5 * out + thick]);
        translate([0, out - root]) square([shaft / 2 + root, thick + 2 * root]);
    }
    for (high = [out - root, out + thick + root]) translate([shaft / 2 + root, high]) circle(r = root);
}
