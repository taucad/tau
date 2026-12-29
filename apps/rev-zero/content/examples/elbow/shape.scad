// What the bones have in common. X is across, Y towards the back, and Z along the bone.

// Smooth steps along the bone: each row is [height, half width, half depth, how far back].
module skin(rows) {
    for (i = [0 : len(rows) - 2]) hull() {
        slice(rows[i]);
        slice(rows[i + 1]);
    }
}
module slice(row) {
    translate([0, row[3], row[0]]) scale([row[1], row[2], 1]) cylinder(h = 0.02, r = 1);
}

// A shaft that is wide at both ends and slim between them.
module shaft(from, to, foot, foot_deep, waist, waist_deep, neck, neck_deep, back) {
    steps = 12;
    skin([for (i = [0 : steps])
        let (t = i / steps, low = pow(1 - t, 3), high = pow(t, 4))
        [from + (to - from) * t,
         waist + (foot - waist) * low + (neck - waist) * high,
         waist_deep + (foot_deep - waist_deep) * low + (neck_deep - waist_deep) * high,
         back * high + 0.6 * sin(180 * t)]]);
}

// The rounded end that the next bone turns on, with a groove for the tendon.
module condyles(width, thick) {
    hull() for (side = [-1, 1]) translate([side * (width / 2 - thick * 0.27), 0, 0]) scale([0.54, 1, 1]) sphere(d = thick);
}
