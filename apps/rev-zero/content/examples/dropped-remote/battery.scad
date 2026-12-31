// The holder and what is in it, glued to the middle of the board.
$fn = 64;
translate([-13, -13, 0]) linear_extrude(1.5) offset(r = 2) offset(delta = -2) square(26);
translate([0, 0, 1.5]) cylinder(d = 24, h = 5);
