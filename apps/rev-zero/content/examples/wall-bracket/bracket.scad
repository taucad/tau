// A strap, bent round where the wall and the shelf meet. The wall is at y = 0, the shelf lies on z = 0.
out = 150;     // [80:5:250]
down = 90;     // [50:5:200]
wide = 30;     // [15:1:60]
thick = 5;     // [3:0.5:10]
bend = 6;      // [3:1:20] The radius inside the bend.
$fn = 96;

rotate([0, 0, -90]) rotate([90, 0, 0]) translate([0, 0, -wide / 2]) linear_extrude(wide) {
    translate([0, -down]) square([thick, down - bend - thick]);
    translate([bend + thick, -thick]) square([out - bend - thick, thick]);
    translate([bend + thick, -bend - thick]) intersection() {
        difference() {
            circle(r = bend + thick);
            circle(r = bend);
        }
        translate([-bend - thick, 0]) square(bend + thick);
    }
}
