// The room that a hook may take up, with a groove for the strap of a bag. It is far more than 5 kg need. The study
// finds which of it does the work.
out = 30;    // [25:5:80] From the wall to the front
high = 28;   // [20:2:90]
wide = 8;    // [6:1:30]
strap = 10;  // [8:1:20] How wide the groove is
$fn = 48;

translate([-wide / 2, 0, 0]) difference() {
    cube([wide, out, high]);
    // Its middle is 9 mm from the front.
    translate([-1, 9, high]) rotate([0, 90, 0]) cylinder(d = strap, h = wide + 2);
}
