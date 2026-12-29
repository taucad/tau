// Outer width (mm)
width = 120; // [60:200]
// Wall thickness (mm)
wall = 2.4; // [1.2:0.1:6]
// Number of holes in the floor
holes = 6; // [0:12]
// How far the tray leans back (°)
lean = 15; // [0:45]
// Weight (g), by changing wall
mass = 60; // [30:120]
/* [Look] */
// Finish
finish = "matte"; // [matte, gloss]

/* [Hidden] */
// room inside (mm)
inside = width - 2 * wall;
assert(holes * 12 <= inside, "holes leave a floor");

module rounded(x, y, r, h) { linear_extrude(h) offset(r) square([x - 2 * r, y - 2 * r], center = true); }

rotate([lean, 0, 0]) color(finish == "matte" ? "#777777" : "#dddddd") difference() {
  rounded(width, 80, 8, 30);
  translate([0, 0, wall]) rounded(inside, 80 - 2 * wall, 6, 30);
  for (i = [0 : 1 : holes - 1]) translate([(i - (holes - 1) / 2) * 12, 0, -5]) cylinder(r = 4, h = 20);
}
