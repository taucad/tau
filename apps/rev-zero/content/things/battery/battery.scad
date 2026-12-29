// A round cell of the size AA, LR6 in IEC 60086: 14.5 mm across and 50.5 mm high at most, its pole included.
/* [Hidden] */
$fn = 72;
color("#b8bbbf") {
  cylinder(d = 13.6, h = 0.6);
  translate([0, 0, 49]) cylinder(d = 13, h = 0.5);
  translate([0, 0, 49.5]) cylinder(d = 5.5, h = 1);
}
color("#26292e") translate([0, 0, 0.6]) cylinder(d = 14.5, h = 36);
color("#b06a35") translate([0, 0, 36.6]) cylinder(d = 14.5, h = 12.4);
