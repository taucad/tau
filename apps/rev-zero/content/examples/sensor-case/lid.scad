// The lid, with a lip that locates it and a screw in each corner.
// Slots for air
vents = true;
/* [Hidden] */
$fn = 64;

module outline(width, depth, corner) {
    offset(r = corner) offset(delta = -corner) square([width, depth], center = true);
}
module corners() {
    for (x = [-22.2, 22.2], y = [-14.2, 14.2]) translate([x, y, 0]) children();
}

difference() {
    union() {
        linear_extrude(2.4) outline(54, 38, 6);
        translate([0, 0, -1.6]) linear_extrude(1.7) difference() {
            outline(49.4, 33.4, 3.6);
            outline(46.4, 30.4, 2.4);
            corners() circle(d = 7);
        }
    }
    corners() translate([0, 0, -1]) cylinder(h = 5, d = 2.8);
    corners() translate([0, 0, 1]) cylinder(h = 3, d = 5.2);
    if (vents) for (x = [-12:4:12]) translate([x, 0, -1]) linear_extrude(5) hull() for (y = [-7, 7]) translate([0, y]) circle(d = 1.8);
}
color("DimGray") corners() {
    translate([0, 0, 1.05]) difference() {
        cylinder(h = 1.8, d = 4.6);
        translate([0, 0, 0.8]) cylinder(h = 2, d = 2.3, $fn = 6);
    }
    translate([0, 0, -7]) cylinder(h = 8.1, d = 2.2);
}
