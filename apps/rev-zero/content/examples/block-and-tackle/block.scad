// The two cheeks that hold a pair of wheels, 48 mm apart. The lower block has its hook below.
up = 1; // [-1, 1]
$fn = 48;
for (y = [-5.6, 4.1]) translate([0, y, 0]) rotate([-90, 0, 0]) hull() {
    for (x = [-24, 24]) translate([x, 0, 0]) cylinder(h = 1.5, d = 14);
    translate([0, -up * 16, 0]) cylinder(h = 1.5, d = 14);
}
translate([-5, -4.5, up * 16 - 4]) cube([10, 9, 8]);
translate([0, 0, up * 16]) scale([1, 1, up]) cylinder(h = up > 0 ? 27 : 29, d = 6);
