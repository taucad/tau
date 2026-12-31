// The gear both wheels of the box are made from.
include <BOSL2/std.scad>
include <BOSL2/gears.scad>

module gear(teeth, bore) {
    difference() {
        spur_gear(circ_pitch = 5, teeth = teeth, thickness = 9, shaft_diam = bore, backlash = 0.2, anchor = BOTTOM);
        if (teeth > 20) zrot_copies(n = 5) translate([13, 0, -1]) cylinder(h = 12, d = 7);
    }
}
