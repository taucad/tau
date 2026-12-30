// Wood with a pocket for the magnet, which lies 1 mm deep.
difference() {
    translate([-16, -12, 0]) cube([32, 24, 11]);
    translate([0, 0, 5]) cylinder(d = 10, h = 10, $fn = 96);
}
