// A small boat with its bow towards the quay. The origin is under its post, at the keel.
$fn = 48;

module ring(z, wide, front, back) translate([0, 0, z]) hull() {
    translate([front, 0, 0]) cylinder(h = 0.5, r = 1.5);
    translate([front + 34, 0, 0]) scale([1.2, 1, 1]) cylinder(h = 0.5, d = wide);
    translate([back - 6, 0, 0]) translate([-1, -wide * 0.42, 0]) cube([2, wide * 0.84, 0.5]);
}

difference() {
    hull() { ring(0, 26, 0, 96); ring(29.5, 58, -14, 112); }
    hull() { ring(8, 22, 14, 90); ring(30, 50, -4, 107); }
}
