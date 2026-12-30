// A slope and a flat, with a rim on both sides and at the end.
slope = 10;
run = 170;
flat = 420;
width = 34;
/* [Hidden] */
rim = 4;
floor_ = 12;

module side(high) rotate([90, 0, 0]) linear_extrude(rim, center = true) polygon([
    [-run * cos(slope), 0], [flat, 0], [flat, high], [0, high], [-run * cos(slope), high + run * sin(slope)],
]);
rotate([90, 0, 0]) linear_extrude(width, center = true) polygon([
    [-run * cos(slope), 0], [flat, 0], [flat, floor_ - 1], [0, floor_ - 1], [0, floor_], [-run * cos(slope), floor_ + run * sin(slope)],
]);
for (y = [-1, 1]) translate([0, y * (width + rim) / 2, 0]) side(floor_ + 6);
translate([flat, -width / 2 - rim, 0]) cube([rim, width + 2 * rim, floor_ + 14]);
