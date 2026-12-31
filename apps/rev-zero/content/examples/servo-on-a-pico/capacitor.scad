// An electrolytic capacitor of 470 uF and 16 V: 8 mm across and 11.5 mm high, its wires 3.5 mm apart. The plus is in the hole at
// the origin and the minus 5.08 mm towards -Y. It leans over the Pico, out of the way of the jumpers beside it.
/* [Hidden] */
$fn = 48;
apart = 5.08;
lean = [-2, -apart / 2, 7.5];

module leg(y, to) color("#c4c5c8") for (piece = [[[0, y, -5], [0, y, 1]], [[0, y, 1], [lean[0], lean[1] + to, lean[2] + 0.2]]])
  hull() for (point = piece) translate(point) sphere(d = 0.6, $fn = 10);

leg(0, 1.75);
leg(-apart, -1.75);
color("#23263a") translate(lean) cylinder(d = 8, h = 11.3);
color("#c9cacd") translate(lean) translate([0, 0, 11.3]) cylinder(d = 7, h = 0.2);
// The stripe marks the minus.
color("#dcdde2") translate(lean) intersection() {
  translate([-1.5, -4.05, 0.5]) cube([3, 1, 10.3]);
  cylinder(d = 8.1, h = 11.3);
}
