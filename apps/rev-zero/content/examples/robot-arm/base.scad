// The foot, bolted to the bench. The turret stands on top of it.
// Across the foot (mm)
width = 96; // [90:2:140]
/* [Hidden] */
$fn = 96;

difference() {
    union() {
        cylinder(h = 6, d = width);
        cylinder(h = 14, d1 = 78, d2 = 66);
    }
    for (angle = [45:90:315]) rotate([0, 0, angle]) translate([width / 2 - 6, 0, -1]) cylinder(h = 20, d = 5.5, $fn = 32);
    translate([0, 0, -1]) cylinder(h = 10, d = 40);
}
