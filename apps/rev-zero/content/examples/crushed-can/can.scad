// A can of 0.33 litres, closed at both ends. The dent in its side is where it starts to fold.
$fn = 72;
radius = 33;
height = 122;
wall = 0.1;
module body(r, h) {
    difference() {
        cylinder(r = r, h = h);
        translate([r + 26, 0, height / 2]) sphere(r = 27);
    }
}
difference() {
    body(radius, height);
    difference() {
        translate([0, 0, wall]) cylinder(r = radius - wall, h = height - 2 * wall);
        translate([radius + 26, 0, height / 2]) sphere(r = 27 + wall);
    }
}
