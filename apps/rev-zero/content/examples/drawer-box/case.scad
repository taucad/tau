// The box: a deep tray on top and a slot for the drawer under it. The origin is in the middle of its bottom.
// With wood thicker than 8 mm, the drawer would not fit.

// Thickness of the wood (mm)
wall = 8; // [6:1:8]
/* [Hidden] */
size = [160, 110, 90];
$fn = 32;

difference() {
    translate([-size.x / 2, -size.y / 2, 0]) cube(size);
    translate([-size.x / 2 + wall, -size.y / 2 + wall, 50]) cube([size.x - 2 * wall, size.y - 2 * wall, 50]);
    // Open to the front.
    translate([-size.x / 2 + wall, -size.y / 2 - 1, 8]) cube([size.x - 2 * wall, size.y - wall + 1, 34]);
}
