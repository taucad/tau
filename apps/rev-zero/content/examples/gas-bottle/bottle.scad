include <sizes.scad>

difference() {
    union() {
        cylinder(r = inside + wall, h = inside + wall + tall);
        translate([0, 0, inside + wall + tall]) {
            sphere(r = inside + wall);
            // Where the valve is screwed on.
            cylinder(d = 16, h = inside + wall + 12);
        }
    }
    room();
}
