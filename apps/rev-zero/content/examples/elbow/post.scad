// Holds the upper arm by its head, from behind.
$fn = 64;

hull() {
    cylinder(h = 3, d = 170);
    translate([0, 0, 3]) cylinder(h = 7, d = 168);
    translate([0, 0, 15]) cylinder(h = 1, d = 150);
}
translate([0, 58, 10]) cylinder(h = 606, d = 16);
// The arm at the top, with a socket for the head of the bone.
difference() {
    union() {
        translate([0, 58, 616]) sphere(d = 16);
        hull() {
            translate([0, 58, 616]) sphere(d = 16);
            translate([0, 6, 628]) sphere(d = 16);
        }
        translate([0, 0, 616]) scale([1, 1, 0.8]) sphere(d = 62);
    }
    translate([0, 0, 611]) sphere(d = 49);
    translate([0, 0, 566]) cube([80, 80, 90], center = true);
}
