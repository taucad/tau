// The lid. The origin is on the hinge, at the back edge of the box, and the lid reaches forward from it.
$fn = 32;

difference() {
    translate([-80, -110, 0]) cube([160, 110, 9]);
    // A groove for the fingers along the front.
    translate([-25, -110, 0]) rotate([0, 90, 0]) cylinder(h = 50, r = 5);
}
