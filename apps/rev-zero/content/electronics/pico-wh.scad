// Raspberry Pi Pico WH: a board of 51 x 21 x 1 mm with two rows of 20 pins, 17.78 mm apart (Pico W data sheet, chapter 2).
// Pin 1 is at the origin, where it enters a hole. The rows run towards -Y, and the USB socket is at +Y.
/* [Hidden] */
$fn = 24;
pitch = 2.54;
across = 7 * pitch;
// The plastic of the headers lies on the breadboard and carries the board.
header = 2.54;
top = header + 1;
middle = [across / 2, -9.5 * pitch];

module at_pins() for (x = [0, across]) for (i = [0:19]) translate([x, -i * pitch]) children();

color("#2f7d4f") translate([middle[0], middle[1], header]) difference() {
  translate([-10.5, -25.5, 0]) cube([21, 51, 1]);
  for (x = [-5.7, 5.7]) for (y = [-23.5, 23.5]) translate([x, y, -1]) cylinder(d = 2.1, h = 3);
}
color("#1d1d1f") for (x = [0, across]) translate([x - pitch / 2, -19.5 * pitch, 0]) cube([pitch, 20 * pitch, header]);
color("#d8b04a") at_pins() translate([-0.32, -0.32, -6]) cube([0.64, 0.64, top + 6.6]);
// The socket stands 1.3 mm over the edge. Its mouth is where the plug goes.
color("#b8b8b8") translate([middle[0], middle[1] + 25.5 + 1.3, top]) difference() {
  translate([-4, -6, 0]) cube([8, 6, 2.9]);
  translate([-3.6, -5, 0.4]) cube([7.2, 6, 2.1]);
}
color("#222222") translate([middle[0] - 3.5, middle[1] - 1, top]) cube([7, 7, 0.9]);
color("#c9cacc") translate([middle[0] - 5, middle[1] - 14, top]) cube([10, 9, 1.6]);
color("#f1f1ee") translate([middle[0] - 6.5, middle[1] + 11, top]) cube([3.4, 4.2, 1.4]);
