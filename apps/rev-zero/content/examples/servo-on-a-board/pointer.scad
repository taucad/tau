// What the servo turns: a needle on its arm, pointing along X.
/* [Needle] */
long = 60; // [30:5:90]
/* [Hidden] */
$fn = 32;
color("#e0392e") {
  cylinder(d = 8, h = 2);
  linear_extrude(2) polygon([[0, -2.5], [long - 8, -2], [long, 0], [long - 8, 2], [0, 2.5]]);
}
