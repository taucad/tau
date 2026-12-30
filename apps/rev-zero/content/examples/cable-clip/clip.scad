// A stand with a clip on top. The cable is 200 mm above the table.
$fn = 48;
difference() {
    union() {
        translate([-45, -25, 0]) cube([50, 50, 6]);
        translate([-24, -6, 0]) cube([20, 12, 204]);
    }
    translate([-25, 0, 200]) rotate([0, 90, 0]) cylinder(d = 3.6, h = 22);
    translate([-25, -1.3, 200]) cube([22, 2.6, 5]);
}
