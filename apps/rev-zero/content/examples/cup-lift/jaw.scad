// A finger. The origin is where its pad touches the cup, and it rides on the hand's rail behind.
difference() {
    translate([-48, -12, -12]) cube([18, 9, 24]);
    translate([-44.2, -20, -8.2]) cube([8.4, 30, 16.4]);
}
difference() {
    translate([-31, -12, -9]) cube([55, 9, 18]);
    // Seats for the studs.
    for (side = [-1, 1], up = [-1, 1]) translate([side * 16.43, -0.9, up * 7]) sphere(r = 5, $fn = 40);
}
