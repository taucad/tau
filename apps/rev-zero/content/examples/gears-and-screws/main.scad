// Two gears that mesh, on a plate with screw holes, made with the BOSL2 library.
include <BOSL2/std.scad>
include <BOSL2/gears.scad>
include <BOSL2/screws.scad>

// How many teeth the big wheel has (count)
teeth = 28; // [16:1:40]
// How many teeth the small wheel has (count)
small_teeth = 12; // [9:1:20]
// Turn the wheels (°)
turn = 0; // [0:1:360]
/* [Hidden] */
$fn = 48;
material = "acetal";
pitch = 5;
distance = gear_dist(circ_pitch = pitch, teeth1 = teeth, teeth2 = small_teeth);

module plate() {
    diff() cuboid([distance + 80, 70, 6], rounding = 8, edges = "Z", anchor = BOTTOM) {
        grid_copies([distance + 60, 50]) attach(TOP) screw_hole("M5", length = 20, head = "flat", anchor = TOP);
    }
}
module wheel(count) spur_gear(circ_pitch = pitch, teeth = count, thickness = 8, shaft_diam = 8, anchor = BOTTOM);

color("Gainsboro") plate();
color("SteelBlue") translate([-distance / 2, 0, 7]) zrot(turn) wheel(teeth);
color("Tomato") translate([distance / 2, 0, 7]) zrot(180 / small_teeth * (1 - teeth % 2) - turn * teeth / small_teeth) wheel(small_teeth);
color("DimGray") translate([-distance / 2, 0, 6]) screw("M8", head = "hex", length = 12, anchor = BOTTOM);
color("DimGray") translate([distance / 2, 0, 6]) screw("M8", head = "hex", length = 12, anchor = BOTTOM);
