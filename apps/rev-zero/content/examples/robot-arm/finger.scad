// One finger, closed against its partner at x = 0. It rides on the rail, whose top is at the origin.
// How far it reaches (mm)
reach = 34; // [22:1:50]
/* [Hidden] */
$fn = 32;

difference() {
    translate([0.1, -7, -6]) cube([12, 14, 10]);
    translate([-1, -4.3, -7]) cube([20, 8.6, 7]);
}
rotate([90, 0, 0]) translate([0, 0, -5]) linear_extrude(10) difference() {
    polygon([[0.1, 3], [12.1, 3], [9, reach * 0.55], [4.5, reach], [0.1, reach]]);
    // Grips a round thing in the middle.
    translate([0, reach * 0.62]) circle(d = 7);
}
