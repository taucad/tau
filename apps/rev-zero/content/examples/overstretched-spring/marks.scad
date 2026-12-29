// A line for every 5 mm. The numbers count down from the top, where the pointer is at rest.
$fn = 24;
rotate([90, 0, 0]) linear_extrude(0.3) for (i = [0:5:135]) translate([0, 136 - i]) {
    translate([0, -0.25]) square([i % 10 == 0 ? 8 : 5, 0.5]);
    if (i % 20 == 0) translate([9.5, 0]) text(str(i), size = 4.2, valign = "center");
}
