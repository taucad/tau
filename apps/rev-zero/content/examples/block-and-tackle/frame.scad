// Two posts, a beam and a foot. The load stands on the foot until the rope lifts it.
$fn = 48;
hull() for (x = [-88, 88], y = [-42, 42]) translate([x, y, 0]) { cylinder(h = 10, r = 8); cylinder(h = 12, r = 6); }
for (x = [-86, 86]) translate([x - 7, -10, 10]) cube([14, 20, 360]);
translate([-104, -12, 352]) cube([208, 24, 20]);
// The rope is tied to this.
translate([-36, 0, 330]) cylinder(h = 24, d = 7);
