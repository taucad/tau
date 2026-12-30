// What the tray and the water agree on, in millimetres.
across = 3;     // [2:1:5]
deep = 2;       // [1:1:3]
cube = 30;      // [20:1:40]
wall = 2;       // [1.5:0.5:4]
full = 26;      // [15:1:35]

// The place of every cube of ice, a little narrower at the bottom so that it slips out.
module cubes(height) {
    for (x = [0:across - 1], y = [0:deep - 1])
        translate([wall + cube / 2 + x * (cube + wall), wall + cube / 2 + y * (cube + wall), wall])
            linear_extrude(height, scale = 1 + 0.12 * height / cube) square(cube * 0.88, center = true);
}
