// Keeps the key from feeling what is beside it.
inside = 16;   // [16:1:20]

difference() {
    cylinder(d = 22, h = 1, $fn = 96);
    translate([0, 0, -1]) cylinder(d = inside, h = 3, $fn = 96);
}
