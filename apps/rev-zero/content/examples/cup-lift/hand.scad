// The hand: a fork round the wrist and the rail that the fingers slide on. The origin is the wrist.
$fn = 64;

for (side = [-1, 1]) hull() {
    translate([0, side * 14.5 - 2.5, 0]) rotate([-90, 0, 0]) cylinder(h = 5, d = 18);
    translate([18, side * 14.5 - 2.5, -8]) cube([4, 5, 16]);
}
translate([0, -17, 0]) rotate([-90, 0, 0]) cylinder(h = 34, d = 8);
translate([18, -52, -8]) cube([8, 104, 16]);
