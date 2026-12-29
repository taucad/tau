// The lid, one board. The origin is on the hinge, at the back edge of the chest.
width = 420;
depth = 300;
thickness = 18;

difference() {
    translate([-width / 2, -depth, 0]) cube([width, depth, thickness]);
    // Room for the two hinges.
    for (side = [-1, 1]) translate([side * 140 - 31, -8, -1]) cube([62, 20, 10]);
}
