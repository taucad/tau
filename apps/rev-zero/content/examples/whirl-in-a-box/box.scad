// The edges of the box. Its walls are clear, so they are left out.
inside = 100;
edge = 6;
difference() {
    translate([-inside / 2 - edge, -inside / 2 - edge, 10 - edge]) cube(inside + 2 * edge);
    // The room for the oil, and a window in each side.
    translate([-inside / 2, -inside / 2, 10]) cube(inside);
    for (way = [[1, 0, 0], [0, 1, 0], [0, 0, 1]])
        translate([0, 0, 10 + inside / 2])
            cube([for (a = way) a == 1 ? inside + 4 * edge : inside - 2 * edge], center = true);
}
