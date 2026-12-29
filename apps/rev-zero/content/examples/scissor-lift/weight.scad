// Two kilograms of steel. The origin is in the middle of its bottom.
$fn = 96;

difference() {
    cylinder(h = 90, d = 60);
    translate([0, 0, 88.8]) difference() {
        cylinder(h = 3, d = 48);
        translate([0, 0, -1]) cylinder(h = 6, d = 44);
    }
}
