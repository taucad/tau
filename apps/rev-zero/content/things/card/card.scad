// A card of the size ID-1 of ISO/IEC 7810, as banks give out: 85.60 × 53.98 × 0.76 mm.
size = [85.6, 53.98];
thick = 0.76;
/* [Hidden] */
$fn = 48;

module plate(inset, h) {
  linear_extrude(h) offset(3.18 - inset) square([size[0] - 6.36, size[1] - 6.36], center = true);
}

color("#2c5f8a") difference() {
  plate(0, thick);
  // The contacts of the chip, where ISO/IEC 7816-2 has them.
  translate([-size[0] / 2 + 9.5, 5.5, thick - 0.1]) linear_extrude(1) offset(1.5) square([9.5, 8.5]);
}
color("#c9a24b") translate([-size[0] / 2 + 9.5, 5.5, thick - 0.1]) linear_extrude(0.1) offset(1.5) square([9.5, 8.5]);
