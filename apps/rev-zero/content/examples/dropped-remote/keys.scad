// Soft keys on both sides of the battery.
$fn = 32;
for (x = [-54, -42, -30, 30, 42, 54], y = [-10, 0, 10]) translate([x, y, 0]) {
    cylinder(d = 7, h = 1.5);
    translate([0, 0, 1.5]) cylinder(d1 = 6.5, d2 = 5.5, h = 2);
}
