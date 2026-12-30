// The head. It sits on the round body, which is taken out of it.
radius = 24;
height = 95;
body = 40;
/* [Hidden] */
$fn = 96;

difference() {
    translate([0, 0, height]) sphere(radius);
    translate([0, 0, body]) sphere(body, $fn = 128);
}
