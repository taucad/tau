// A bowl with a bow over it. The cord is tied to the top of the bow.
$fn = 64;
difference() {
    cylinder(d1 = 70, d2 = 100, h = 50);
    translate([0, 0, 4]) cylinder(d1 = 64, d2 = 94, h = 50);
}
translate([0, 0, 48]) rotate([90, 0, 0]) rotate_extrude(angle = 180) translate([47, 0]) circle(d = 5, $fn = 24);
