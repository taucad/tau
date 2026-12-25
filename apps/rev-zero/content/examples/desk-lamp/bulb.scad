// The bulb and its holder, hanging from the origin.
/* [Hidden] */
$fn = 64;

color("DimGray") translate([0, 0, -32]) cylinder(h = 19, d = 18);
color("DimGray") translate([0, 0, -13]) cylinder(h = 4, d = 10);
color([1, 0.93, 0.7]) translate([0, 0, -56]) {
    sphere(d = 32);
    cylinder(h = 25, d1 = 26, d2 = 14);
}
