// What is printed on the face: a line for every 100 g, a long one for every 500 g. 2 kg is three quarters of a turn.
$fn = 24;
turn = 270;

module at(grams) { rotate([0, grams / 2000 * turn, 0]) children(); }

for (g = [0:100:2000]) at(g)
    translate([-0.4, -0.3, g % 500 == 0 ? 23 : 26]) cube([g % 500 == 0 ? 1 : 0.8, 0.3, g % 500 == 0 ? 7 : 4]);

for (i = [0:4]) {
    a = i * turn / 4;
    translate([sin(a) * 17.5, 0, cos(a) * 17.5]) rotate([90, 0, 0])
        linear_extrude(0.3) text(["0", "½", "1", "1½", "2"][i], size = 5.5, halign = "center", valign = "center");
}
translate([-11, 0, 11]) rotate([90, 0, 0]) linear_extrude(0.3) text("kg", size = 4.5, halign = "center", valign = "center");
