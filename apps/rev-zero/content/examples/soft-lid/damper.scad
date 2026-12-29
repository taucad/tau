// The two hinges with their dampers inside. The origin is on their axis.
$fn = 48;

for (side = [-1, 1]) translate([side * 140 - 30, 0, 0]) {
    rotate([0, 90, 0]) cylinder(h = 60, d = 12);
    translate([4, 0, -45]) cube([52, 3, 45]);
}
