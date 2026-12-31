// A post with a slot that holds the board at its end.
wide = 60;
post = 40;
difference() {
    translate([-wide / 2, 0, 0]) cube([wide, post, 175]);
    // The board goes in from the front.
    translate([-25, -1, 150]) cube([50, post + 2, 3]);
}
translate([-70, -60, 0]) cube([140, 160, 10]);
