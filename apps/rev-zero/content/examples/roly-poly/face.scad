// Two eyes and a nose, on the front of the head.
radius = 24;
height = 95;
/* [Hidden] */
$fn = 32;

module on_head(turn, up) translate([0, 0, height]) rotate([0, 0, turn]) rotate([up, 0, 0]) translate([0, -radius + 0.6, 0]) children();
for (side = [-1, 1]) on_head(side * 20, -14) scale([1, 0.5, 1]) sphere(3);
on_head(0, 4) scale([1, 1.3, 0.8]) sphere(2.6);
