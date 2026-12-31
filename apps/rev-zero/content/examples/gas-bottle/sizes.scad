// What the bottle and the gas agree on, in millimetres.
inside = 20;   // [12:1:30]
wall = 5;      // [2:0.5:8]
tall = 40;     // [20:5:120] The straight part.
$fn = 96;

// The room for the gas: round at both ends.
module room() {
    translate([0, 0, inside + wall]) union() {
        cylinder(r = inside, h = tall);
        sphere(r = inside);
        translate([0, 0, tall]) sphere(r = inside);
    }
}
