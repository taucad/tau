include <sizes.scad>

translate([0, 0, wall]) cylinder(h = tall - wall - rim, d1 = wide(wall), d2 = wide(tall - rim));
