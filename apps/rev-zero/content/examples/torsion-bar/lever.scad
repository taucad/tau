// 100 N at 100 mm from the bar make 10 N·m.
translate([100, 0, 0]) rotate([90, 0, 90]) linear_extrude(10) hull() { circle(d = 26, $fn = 64); translate([100, 0]) circle(d = 14, $fn = 48); }
