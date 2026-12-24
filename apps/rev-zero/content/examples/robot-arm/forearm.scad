// The forearm with the rail the fingers slide on. The origin is the elbow.
$fn = 64;

difference() {
    union() {
        translate([-6, 0, 0]) rotate([90, 0, 90]) linear_extrude(12) hull() {
            circle(d = 18);
            translate([0, 72]) circle(d = 13);
        }
        translate([-34, -4, 78]) cube([68, 8, 8]);
        translate([-6, -4, 70]) cube([12, 8, 9]);
    }
    translate([-10, 0, 0]) rotate([0, 90, 0]) cylinder(h = 20, d = 6.4);
    for (height = [22:16:54]) translate([-10, 0, height]) rotate([0, 90, 0]) cylinder(h = 20, d = 7);
}
