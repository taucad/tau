// One of the eleven wedges. Its middle is straight above the origin, which is the middle of the arch.
inside = 100;
thick = 36;
deep = 50;
count = 11;

half = 90 / count;
outside = inside + thick;
rotate([90, 0, 0]) linear_extrude(deep, center = true) polygon([
    [-inside * sin(half), inside * cos(half)],
    [inside * sin(half), inside * cos(half)],
    [outside * sin(half), outside * cos(half)],
    [-outside * sin(half), outside * cos(half)],
]);
