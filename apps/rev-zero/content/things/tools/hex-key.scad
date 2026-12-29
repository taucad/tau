// A key for hexagon sockets, as ISO 2936 has it: the arms of a 5 mm key are 85 and 33 mm long. It lies flat.
/* [Hidden] */
across = 5;
long = 85;
short = 33;
// From its middle to a corner.
half = across / cos(30) / 2;
// Of the bend, along the middle of the bar.
bend = across * 1.5;

module bar(l) { linear_extrude(l) rotate(30) circle(half, $fn = 6); }

translate([-long / 2, -short / 2, across / 2]) {
  translate([bend + half, half, 0]) rotate([0, 90, 0]) bar(long - bend - half);
  translate([half, bend + half, 0]) rotate([-90, 0, 0]) rotate(90) bar(short - bend - half);
  translate([bend + half, bend + half, 0]) rotate(180) rotate_extrude(angle = 90, $fn = 96)
    translate([bend, 0]) circle(half, $fn = 6);
}
