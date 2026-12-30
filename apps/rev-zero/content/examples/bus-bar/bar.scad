// Wide where the current comes in, narrow where it leaves, with a hole for a bolt at each end.
wide = 40;     // [20:5:60]
narrow = 20;   // [15:5:60]
thick = 5;     // [3:1:10]

difference() {
    translate([0, -wide / 2, 0]) linear_extrude(thick)
        polygon([[-75, 0], [75, 0], [75, narrow], [10, narrow], [10, wide], [-75, wide]]);
    translate([-63, 0, -1]) cylinder(d = 9, h = thick + 2, $fn = 48);
    translate([65, (narrow - wide) / 2, -1]) cylinder(d = 9, h = thick + 2, $fn = 48);
}
