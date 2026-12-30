// The board. Its end, 20 mm of it, sits in the wall.
length = 300; // [150:10:400]
width = 80; // [60:5:120]
thickness = 18; // [9:1:30]
translate([-20, -width / 2, 0]) cube([length + 20, width, thickness]);
