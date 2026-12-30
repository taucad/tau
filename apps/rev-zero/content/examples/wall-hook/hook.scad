// A plate, a round peg that grows wider towards it, and a tip that keeps the coat on.
out = 60;      // [30:5:100]
round = 10;    // [6:1:16]
root = 4;      // [1:1:8] The radius where the peg meets the plate.
plate = 5;     // [3:1:8]
$fn = 64;

rotate([0, 0, -90]) {
    translate([0, -18, -24]) cube([plate, 36, 48]);
    rotate([0, 90, 0]) {
        translate([0, 0, plate - 0.5]) cylinder(d = round, h = out - plate + 0.5);
        rotate_extrude() difference() {
            translate([0, plate - 0.5]) square([round / 2 + root, root + 0.5]);
            translate([round / 2 + root, plate + root]) circle(r = root);
        }
    }
    hull() {
        translate([out, 0, 0]) sphere(d = round);
        translate([out + 6, 0, 14]) sphere(d = round);
    }
}
