// The bed, and a clamp over the strip and the wire. Its rounded nose is what they bend round.
$fn = 48;
translate([-60, -35, 0]) cube([59, 70, 30]);
for (y = [-35, 29]) translate([-4, y, 14]) cube([5, 6, 10]);
difference() {
    hull() {
        translate([-55, -35, 29.9]) cube([40, 70, 12]);
        translate([-3, -35, 34.2]) rotate([-90, 0, 0]) cylinder(r = 3, h = 70);
    }
    translate([-26, -30, 29]) cube([30, 28, 2.2]);
    translate([-26, 17.3, 29]) cube([30, 1.4, 2.2]);
}
