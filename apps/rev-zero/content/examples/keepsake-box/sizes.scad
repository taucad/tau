// What the parts of the box agree on, in millimetres.
wide = 120;
deep = 80;
tall = 44;
wall = 7;
round = 9;
lid = 12;

// A slab with round corners. It reaches from y = 0 to the front, so its hinge is at the back.
module slab(height, inset = 0) {
    translate([0, -deep / 2, 0]) linear_extrude(height) offset(r = round - inset, $fn = 64)
        square([wide - 2 * round, deep - 2 * round], center = true);
}
