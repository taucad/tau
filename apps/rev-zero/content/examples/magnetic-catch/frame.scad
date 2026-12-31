// Wood with a pocket for the magnet, which lies 1 mm deep. Cut open in the middle, to show what is inside.
difference() {
    translate([-16, 0, 0]) cube([32, 12, 11]);
    translate([0, 0, 5]) cylinder(d = 10, h = 10, $fn = 96);
}
