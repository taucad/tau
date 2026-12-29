// The pan with its rod. The origin is at the bottom of the plate, in the middle.
$fn = 96;
rotate_extrude() polygon([[0, 2.2], [62.5, 2.2], [63.5, 0.6], [65, 0.6], [65.4, 2], [64, 4], [0, 4]]);
difference() {
    union() {
        translate([0, 0, -64]) cylinder(h = 67, d = 12);
        translate([0, 0, 0.6]) cylinder(h = 2, d = 46);
    }
    translate([0, 0, -65]) cylinder(h = 64, d = 9);
}
