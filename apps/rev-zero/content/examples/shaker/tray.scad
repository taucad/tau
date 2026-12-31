// A tray with a low rim. Its top is at the origin.
size = [130, 62, 6];
rim = 3;

difference() {
    translate([-size[0] / 2, -size[1] / 2, -size[2]]) cube([size[0], size[1], size[2] + rim]);
    translate([-size[0] / 2 + rim, -size[1] / 2 + rim, 0]) cube([size[0] - 2 * rim, size[1] - 2 * rim, rim + 1]);
}
