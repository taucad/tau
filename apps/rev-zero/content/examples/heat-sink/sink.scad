// A base with fins that air passes between.
wide = 40;      // [20:5:80]
base = 4;       // [2:0.5:8]
fins = 9;       // [3:1:15]
thick = 1.5;    // [1:0.25:3]
tall = 18;      // [5:1:40]

translate([-wide / 2, -wide / 2, 0]) cube([wide, wide, base]);
for (i = [0:fins - 1])
    translate([-wide / 2 + i * (wide - thick) / (fins - 1), -wide / 2, 0]) cube([thick, wide, base + tall]);
