// Wide where the current comes in, narrow where it leaves.
wide = 40;     // [20:5:60]
narrow = 20;   // [10:5:60]
thick = 5;     // [3:1:10]

translate([-75, -wide / 2, 0]) cube([85, wide, thick]);
translate([10, -wide / 2, 0]) cube([65, narrow, thick]);
