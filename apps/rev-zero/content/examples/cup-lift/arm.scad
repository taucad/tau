// The arm. The origin is the shoulder, and the wrist is 160 mm along X.
reach = 160;
$fn = 64;

rotate([90, 0, 0]) translate([0, 0, -11]) linear_extrude(22) difference() {
    hull() {
        circle(d = 26);
        translate([reach, 0]) circle(d = 18);
    }
    circle(d = 10.4);
    translate([reach, 0]) circle(d = 8.4);
    hull() {
        translate([32, 0]) circle(d = 12);
        translate([reach - 28, 0]) circle(d = 8);
    }
}
