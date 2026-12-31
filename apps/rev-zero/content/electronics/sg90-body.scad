// The case of a 9 g servo of the SG90 kind, 22.2 x 11.8 mm, about 31 mm high with its shaft ("SG90 9 g Micro Servo"), with a
// short piece of its lead and the plug. Copies differ by a millimetre. The case stands on Z = 0 with its middle at the origin.
/* [Hidden] */
$fn = 48;
// Where the shaft is along the case.
shaft = 5.5;
// The mouth of the plug, with the brown, the red and the orange wire at -2.54, 0 and 2.54. It is as high as it is in sg90.usda.
mouth = [0, -30, 1.3];

module strand(points, d) for (i = [0:len(points) - 2]) hull() {
  translate(points[i]) sphere(d = d, $fn = 12);
  translate(points[i + 1]) sphere(d = d, $fn = 12);
}

color("#1c50c0") {
  translate([-11.1, -5.9, 0]) cube([22.2, 11.8, 22.7]);
  difference() {
    translate([-16.1, -5.9, 15.9]) cube([32.2, 11.8, 2.5]);
    for (x = [-13.9, 13.9]) translate([x, 0, 15]) cylinder(d = 2, h = 5);
  }
  translate([shaft, 0, 22.7]) cylinder(d = 11.8, h = 4);
  translate([shaft - 6, 0, 22.7]) cylinder(d = 5.5, h = 4);
}
color("#f2f2f2") translate([shaft, 0, 26.7]) cylinder(d = 4.6, h = 3.2);
wires = [[-1, "#6b4423"], [0, "#c8281e"], [1, "#f08a1d"]];
for (wire = wires) color(wire[1]) strand([
  [wire[0] * 1.2, -5, 4],
  [wire[0] * 1.2, -9, 3.6],
  [wire[0] * 1.6, -12.5, 1.6],
  [wire[0] * 2.54, -16.5, 1.3],
], 1.2);
color("#1d1d1f") translate(mouth) difference() {
  translate([-3.81, 0, -1.27]) cube([7.62, 14, 2.54]);
  for (wire = wires) translate([wire[0] * 2.54 - 0.45, -1, -0.45]) cube([0.9, 9, 0.9]);
}
