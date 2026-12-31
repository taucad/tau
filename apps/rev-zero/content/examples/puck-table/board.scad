// The board, 12 mm thick, with the lines of a field.
$fn = 96;
difference() {
  translate([-220, -220, 0]) cube([440, 440, 12]);
  // Too shallow for a puck to feel.
  translate([0, 0, 11.8]) difference() { cylinder(r = 60, h = 1); translate([0, 0, -1]) cylinder(r = 57, h = 3); }
}
