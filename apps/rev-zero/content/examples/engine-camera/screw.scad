// A screw of 6 mm, from the top of the foot down.
$fn = 48;
translate([0, 0, -12]) cylinder(d = 6, h = 12);
difference() {
    cylinder(d = 10, h = 6);
    translate([0, 0, 3]) cylinder(d = 5.8, h = 4, $fn = 6);
}
