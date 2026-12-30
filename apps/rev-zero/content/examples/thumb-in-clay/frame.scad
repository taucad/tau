// A plate for the clay, and an arm that guides the tip straight down.
$fn = 64;
translate([-40, -40, 0]) cube([80, 100, 6]);
translate([-12.5, 46, 1]) cube([25, 14, 111]);
difference() {
    translate([-12, -12, 98]) cube([24, 72, 14]);
    translate([0, 0, 90]) cylinder(r = 7.4, h = 30);
}
