// Four pipes that are shut below. Each is a quarter as long as the waves of its tone, less what swings along above its end.
bore = 10;     // [6:0.5:14]
wall = 2;      // [1.2:0.2:4]
lowest = 1046.5; // [700:0.5:1400] The longest pipe, in hertz. The others make a major chord with it.
$fn = 64;

sound = 343200; // Millimetres in a second, at 20 °C.
function deep(tone) = sound / tone / 4 - 0.61 * bore / 2;
tones = [1, 5 / 4, 3 / 2, 2];

difference() {
    for (i = [0:3]) translate([i * (bore + wall), 0, 0]) cylinder(d = bore + 2 * wall, h = deep(lowest * tones[i]) + wall);
    for (i = [0:3]) translate([i * (bore + wall), 0, wall]) cylinder(d = bore, h = 200);
}
