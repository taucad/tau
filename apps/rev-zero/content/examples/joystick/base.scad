// The housing of a joystick. The stick turns about the origin, 24 mm above the desk.
width = 76; // [68:1:100]
$fn = 96;

module block(w, h, r) linear_extrude(h) offset(r) square(w - 2 * r, center = true);

difference() {
  union() {
    translate([0, 0, -24]) block(width, 5, 12);
    translate([0, 0, -19]) block(width - 6, 25, 10);
    // The collar round the ball.
    translate([0, 0, 6]) cylinder(r1 = 22, r2 = 19, h = 5);
  }
  // Room for the ball and for what turns with it.
  sphere(r = 16.4);
  translate([0, 0, -18]) cylinder(r = 16.4, h = 18);
  // The rim.
  cylinder(r = 14.2, h = 20);
  // Screws hold it to the desk.
  for (x = [-1, 1], y = [-1, 1])
    translate([x * (width / 2 - 10), y * (width / 2 - 10), -25]) cylinder(d = 4.4, h = 40);
}
