// The drawer. The origin is under the middle of its bottom, with the drawer closed.
wall = 5;

difference() {
    translate([-71, -55, 0]) cube([142, 101, 32]);
    translate([-71 + wall, -55 + wall + 3, wall]) cube([142 - 2 * wall, 101 - 2 * wall - 3, 40]);
}
