// The bench and the post. The shoulder is 90 mm above the top of the bench.
$fn = 64;

translate([-60, -60, 0]) cube([340, 120, 10]);
for (side = [-1, 1]) hull() {
    translate([0, side * 17 - 4, 100]) rotate([-90, 0, 0]) cylinder(h = 8, d = 28);
    translate([-26, side * 17 - 4, 5]) cube([52, 8, 5]);
}
translate([0, -26, 100]) rotate([-90, 0, 0]) cylinder(h = 52, d = 10);
