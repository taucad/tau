// A rim that the pucks bounce back from.
difference() {
  linear_extrude(26) offset(10) square(440, center = true);
  translate([-220, -220, -1]) cube([440, 440, 40]);
}
