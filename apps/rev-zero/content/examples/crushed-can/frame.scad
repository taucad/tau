// Two posts, a bed and a head with a hole for the rod.
$fn = 72;
translate([-75, -50, 0]) cube([150, 100, 12]);
for (x = [-1, 1]) translate([x * 65, 0, 0]) translate([0, 0, 1]) cylinder(d = 14, h = 189);
difference() {
    translate([-75, -18, 180]) cube([150, 36, 16]);
    translate([0, 0, 170]) cylinder(d = 22.8, h = 40);
}
