// The four screws of the lid, with its underside at the origin.
$fn = 64;

color("DimGray") for (x = [-22.2, 22.2], y = [-14.2, 14.2]) translate([x, y, 0]) {
    translate([0, 0, 1.05]) difference() {
        cylinder(h = 1.8, d = 4.6);
        translate([0, 0, 0.8]) cylinder(h = 2, d = 2.3, $fn = 6);
    }
    translate([0, 0, -7]) cylinder(h = 8.1, d = 2.2);
}
