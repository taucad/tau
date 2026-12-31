// One plinth for both, with a spindle under each platter.
$fn = 64;
hull() for (x = [-160, 160], y = [-75, 75]) translate([x, y, 0]) { cylinder(r = 10, h = 27); cylinder(r = 7, h = 30); }
for (x = [-85, 85]) translate([x, 0, 0]) cylinder(r = 12, h = 32.8);
// Where the mark is at the start.
for (x = [-85, 85]) translate([x, -78, 29]) cylinder(r1 = 3, r2 = 0.6, h = 5, $fn = 24);
