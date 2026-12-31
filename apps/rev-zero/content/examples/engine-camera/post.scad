// A post on a foot with two screws. Taller or thinner, it swings more slowly, and further.
tall = 90;     // [40:1:160]
deep = 10;     // [6:0.5:16] Along the way that the engine shakes.
wide = 16;     // [10:1:30]
foot = 6;      // [4:1:10]
$fn = 48;

module screwed(at) {
    translate([at, 0, -1]) cylinder(d = 6.4, h = foot + 2);
}

difference() {
    translate([-34, -wide / 2, 0]) cube([68, wide, foot]);
    screwed(-25);
    screwed(25);
}
// A round corner at the bottom, where the post is bent hardest.
translate([0, wide / 2, foot]) rotate([90, 0, 0]) linear_extrude(wide) {
    translate([-deep / 2, 0]) square([deep, tall]);
    for (side = [-1, 1]) scale([side, 1]) difference() {
        translate([deep / 2, 0]) square(5);
        translate([deep / 2 + 5, 5]) circle(5);
    }
}
