// The eight small bones of the wrist, for a right hand seen with the thumb at +X. The origin is the middle of the wrist.
$fn = 28;

module pebble(at, size, turn = [0, 0, 0]) {
    translate(at) rotate(turn) hull() {
        scale(size / 2) sphere(r = 0.9);
        cube([size[0] * 0.62, size[1] * 0.66, size[2] * 0.62], center = true);
    }
}
// The row that turns on the forearm.
pebble([11, -1.5, 4.5], [15, 14, 19], [0, 38, 0]);
pebble([-1, 0, 4], [15, 16, 14]);
pebble([-13, 0, 6.5], [15, 14, 15], [0, -25, 0]);
pebble([-15, -9, 6], [9, 8, 10]);
// The row that carries the palm.
pebble([18, -4, 14], [13, 14, 11], [0, 35, 0]);
pebble([13, 0, 22.5], [12, 16, 18], [0, 8, 0]);
pebble([2.5, 0, 20.5], [14, 18, 26]);
pebble([-11.5, 0, 19.5], [18, 16, 21], [0, -12, 0]);
