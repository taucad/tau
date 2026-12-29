// Three kilograms of steel.
$fn = 96;

difference() {
    cylinder(h = 62, d = 89);
    translate([0, 0, 60.8]) difference() {
        cylinder(h = 3, d = 74);
        translate([0, 0, -1]) cylinder(h = 6, d = 70);
    }
}
