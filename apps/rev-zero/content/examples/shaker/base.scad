// The bed that both trays run on, with a rail on each side of them.
length = 220;
width = 170;
/* [Hidden] */
lane = 80;

translate([-length / 2, -width / 2, -24]) cube([length, width, 14]);
for (y = [-lane, 0, lane]) translate([-length / 2, y - 5, -11]) cube([length, 10, 8]);
