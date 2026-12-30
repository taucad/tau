// A square table.
side = 600; // [400:50:900]
leg = 45;
translate([-side / 2, -side / 2, 678]) cube([side, side, 22]);
for (x = [-1, 1], y = [-1, 1])
    translate([x * (side / 2 - 45) - leg / 2, y * (side / 2 - 45) - leg / 2, 0]) cube([leg, leg, 679]);
