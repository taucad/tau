// A piece of a steel door on a foot. Its front is at y = 0.
size = [130, 150, 3];

translate([-size[0] / 2, 0, 0]) cube([size[0], size[2], size[1]]);
translate([-size[0] / 2, -30, 0]) cube([size[0], 70, 4]);
