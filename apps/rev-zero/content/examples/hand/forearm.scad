// The ends of the two bones of the forearm, cut off where the stand holds them. The wrist's middle is at `height`.
height = 128;
/* [Hidden] */
$fn = 40;

module bone(x, thick, wide, deep, top) {
    steps = 10;
    for (i = [0 : steps - 1]) hull() for (t = [i / steps, (i + 1) / steps]) let (flare = pow(t, 5))
        translate([x + (x > 0 ? -2 : 1.5) * (1 - t), 0, 13 + (top - 13) * t])
            scale([thick + (wide - thick) * flare, thick + (deep - thick) * flare, 1]) cylinder(h = 0.02, r = 1);
}
difference() {
    union() {
        bone(8, 6.5, 14, 9.5, height - 2);
        bone(-14.5, 5, 7.5, 7, height - 4);
    }
    // Hollow for the wrist, which turns in it.
    translate([-1, 0, height + 6]) scale([1.7, 1, 1]) sphere(r = 13.5);
}
