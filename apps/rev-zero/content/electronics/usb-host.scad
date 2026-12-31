// The end of a USB cable with a micro plug, which goes into a socket towards -Y. The mouth of the socket is at the origin.
/* [Hidden] */
$fn = 32;
color("#c4c5c8") translate([-3.4, -4.4, -0.9]) cube([6.8, 5.4, 1.8]);
color("#e9e9ea") {
  hull() {
    translate([-5.2, 0.6, -3.2]) cube([10.4, 14, 6.4]);
    translate([-3, 0.6, -3.2]) cube([6, 19, 6.4]);
  }
  translate([0, 19, 0]) rotate([-90, 0, 0]) cylinder(d1 = 5, d2 = 3.4, h = 9);
  translate([0, 27, 0]) rotate([-90, 0, 0]) cylinder(d = 3.4, h = 45);
}
