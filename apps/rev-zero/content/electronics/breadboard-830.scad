// A solderless breadboard with 830 holes. BusBoard BB830: 165.1 x 54.6 x 8.5 mm, 630 holes in rows and four rails of 50.
// Hole a1 is at the origin, the tops of the holes are at Z = 0, and the rows run towards -Y.
/* [Hidden] */
pitch = 2.54;
long = 165.1;
wide = 54.6;
high = 8.5;
// How far the holes go in, and how wide each is. As they look, not measured.
deep = 7;
hole = 1.1;
middle = [5.5 * pitch, -31 * pitch];

module holes() {
  for (row = [0:62]) for (column = [0:9]) translate([(column + (column > 4 ? 2 : 0)) * pitch, -row * pitch]) square(hole, center = true);
  for (x = [-3, -2, 13, 14]) for (i = [0:49]) translate([x * pitch, -(i + floor(i / 5) + 1) * pitch]) square(hole, center = true);
}
module outline() translate(middle) square([wide, long], center = true);
module groove() translate([middle[0], middle[1]]) square([3, long], center = true);

color("#ecebe4") {
  translate([0, 0, -high]) linear_extrude(high - deep) outline();
  translate([0, 0, -deep]) linear_extrude(deep - 3) difference() { outline(); holes(); }
  translate([0, 0, -3]) linear_extrude(3) difference() { outline(); holes(); groove(); }
}
// The lines beside the rails: red for the plus, blue for the minus.
for (line = [[-3.7, "#c8342c"], [-1.3, "#2b5fb0"], [12.3, "#2b5fb0"], [14.7, "#c8342c"]])
  color(line[1]) translate([line[0] * pitch - 0.3, -61 * pitch, 0]) cube([0.6, 60 * pitch, 0.05]);
