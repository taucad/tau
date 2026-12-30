// The pot that the magnet sits in, facing the door, in the sizes of the maker's data sheet.
/* [Hidden] */
$fn = 72;

rotate([90, 0, 0]) {
    translate([0, 0, 0.4]) cylinder(d = 16.3, h = 4.4);
    cylinder(d = 14, h = 0.5);
    cylinder(d = 6.3, h = 11.8);
}
