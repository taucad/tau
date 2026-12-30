// The cup. The origin is in the middle of its bottom.
// Thickness of its wall (mm)
wall = 3.5; // [2.5:0.5:5]
/* [Hidden] */
$fn = 96;

difference() {
    union() {
        cylinder(h = 70, d = 60);
        translate([30, 0, 37]) rotate([90, 0, 0]) rotate_extrude() translate([18, 0]) circle(d = 8, $fn = 32);
    }
    translate([0, 0, 5]) cylinder(h = 70, d = 60 - 2 * wall);
}
