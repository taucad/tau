// A sign for a door, with a raised rim and letters.
long = 140; // [80:5:200]
wide = 40; // [25:1:80]
thick = 4; // [2:0.5:8]
word = "STUDIO";
/* [Hidden] */
$fn = 48;
round = 6;

module plate(inset, height) linear_extrude(height) offset(round - inset) square([long - 2 * round, wide - 2 * round], center = true);

plate(0, thick);
translate([0, 0, thick]) {
    difference() {
        plate(0, 1.5);
        translate([0, 0, -1]) plate(2.5, 4);
    }
    linear_extrude(1.5) text(word, size = wide * 0.42, halign = "center", valign = "center", spacing = 1.1);
}
