include <sizes.scad>

translate([0, 0, -tall]) difference() {
    cylinder(h = tall, d = pot + 2 * wall);
    translate([0, 0, wall]) cylinder(h = tall, d = pot);
}
