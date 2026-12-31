// Two prongs that swing towards each other and apart, and a stem that hardly moves. Longer prongs give a lower tone.
prong = 102;   // [40:1:160]
thick = 6;     // [3:0.5:10]
wide = 8;      // [4:1:14]
gap = 12;      // [6:1:24]
yoke = 14;     // [8:1:24] What holds the prongs together.
stem = 40;     // [20:5:80]
$fn = 64;

across = gap + 2 * thick;
linear_extrude(wide) difference() {
    union() {
        translate([-yoke + 6, 0]) offset(r = 6) square([12, across - 12], center = true);
        translate([-yoke + 6, -across / 2]) square([yoke + prong - 6, across]);
    }
    translate([0, -gap / 2]) offset(r = 1) offset(delta = -1) square([prong + 10, gap]);
}
translate([-yoke - stem, 0, wide / 2]) rotate([0, 90, 0]) cylinder(d = wide - 1, h = stem + yoke / 2);
