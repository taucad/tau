// An arm that gives, with a tooth at its end. Printed on its side, so that no layer is pulled off another.
long = 36;     // [20:2:60]
arm = 3;       // [2:0.25:5] How thick the arm is.
wide = 12;     // [6:1:20]
root = 3;      // [1:0.5:5] The radius where the arm meets the door.
door = 4;      // [3:1:6]
$fn = 64;

linear_extrude(wide) {
    translate([0, -14]) square([door, 28 + arm]);
    translate([door - 1, 0]) square([long + 1, arm]);
    // The tooth slides in on its slope and holds with its step.
    translate([door + long, 0]) polygon([[-9, 0], [0, 0], [0, arm], [-7, arm + 3], [-9, arm + 3]]);
    for (side = [0, 1]) translate([door, side * arm]) mirror([0, 1 - side]) difference() {
        translate([-1, -1]) square(root + 1);
        translate([root, root]) circle(r = root);
    }
}
