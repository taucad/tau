// The cover of the engine that the post is screwed to, with ribs, and a rounded edge.
translate([-60, -40, -24]) {
    linear_extrude(24) offset(r = 8, $fn = 64) offset(delta = -8) square([120, 80]);
    for (y = [12, 22, 58, 68]) translate([8, y - 1.5, 24]) cube([104, 3, 4]);
}
