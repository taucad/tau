// Two runners, two uprights, the bar that stops the arm and the one that the cord is tied to.
$fn = 48;
for (y = [-1, 1]) {
    translate([-105, y * 40 - 7, 0]) cube([230, 14, 28]);
    translate([15, y * 40 - 7, 20]) cube([14, 14, 124]);
    // A brace on either side.
    translate([0, y * 40 - 4, 0]) rotate([90, 0, 0]) translate([0, 0, -4]) linear_extrude(8) polygon([[-52, 24], [-40, 24], [18, 104], [18, 122]]);
}
translate([15, -47, 121]) cube([12, 94, 14]);
translate([105, -40, 26]) cube([14, 80, 24]);
translate([-104, -40, 4]) cube([14, 80, 16]);
