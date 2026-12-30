include <sizes.scad>

difference() {
    cylinder(h = tall, d1 = low, d2 = top);
    translate([0, 0, wall]) cylinder(h = tall, d1 = wide(wall), d2 = wide(wall + tall));
    translate([0, 0, -1]) cylinder(h = wall + 2, d = hole);
}
