// What one reads the heights from: a line every 50 mm, and a longer one every 100.
width = 210;
height = 300;
/* [Hidden] */
thick = 8;

difference() {
    translate([-width / 2, 30, 0]) cube([width, thick, height]);
    for (z = [50 : 50 : height - 20]) translate([-width / 2 - 1, 29, z - 0.75]) cube([z % 100 == 0 ? width + 2 : 22, 2.5, 1.5]);
}
translate([-width / 2, 30, 0]) cube([width, 50, 8]);
