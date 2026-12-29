// A note on card, hung up by its hole. The middle of the hole is the origin.
size = [62, 78, 0.4];
hole = 8;
/* [Hidden] */
$fn = 48;

rotate([90, 0, 0]) translate([0, 0, -size[2] / 2]) difference() {
    translate([-size[0] / 2, 8 - size[1], 0]) cube(size);
    translate([0, 0, -1]) cylinder(d = hole, h = size[2] + 2);
}
