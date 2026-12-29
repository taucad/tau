// One jaw of the peg. The hinge is along Y at the origin, the mouth points down.
side = 1; // [-1, 1]
$fn = 48;
wide = 11;

module shape() {
    difference() {
        polygon([[0.15, -32], [3, -32], [7.6, -24], [8.2, 6], [10.5, 40], [9, 44], [6.6, 44], [0.15, 1]]);
        circle(r = 3.9);
        // Round the line.
        translate([0, -18]) circle(r = 2.1);
        for (z = [-24, -27, -30]) translate([0, z]) rotate(45) square(0.9, center = true);
        // The wire lies in this.
        translate([8.9, -11]) circle(r = 1.4);
    }
}

// Seen from the front, X is across and Z is up.
scale([side, 1, 1]) rotate([90, 0, 0]) translate([0, 0, -wide / 2]) linear_extrude(wide) shape();
