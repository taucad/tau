// A stand for a phone, drawn where the phone lies: the phone leans back by 90 degrees less `lean`.
// How steep it stands
lean = 70; // [60:1:80]
// Across
width = 64; // [50:2:80]
// How far the foot reaches back
back = 12; // [0:1:60]
/* [Hidden] */
$fn = 48;
thick = 4;
// The phone's back, its lower end and its screen, as it lies on its lenses.
rear = 4.05;
end = -73.95;
front = 12.6;
up = 78;

module held() translate([0, 0, up]) rotate([lean, 0, 0]) children();
module bar(x, y, z) translate([x[0], y[0], z[0]]) cube([x[1] - x[0], y[1] - y[0], z[1] - z[0]]);
half = width / 2;

difference() {
    union() {
        held() {
            bar([-half, half], [end - thick, 16], [rear - thick, rear]);
            bar([-half, half], [end - thick, end], [rear - thick, front + thick]);
            bar([-half, half], [end - thick, end + 7], [front, front + thick]);
        }
        bar([-half, half], [-52, back], [0, thick]);
        // The ribs that carry it.
        for (side = [-1, 1]) hull() {
            held() translate([side * (half - thick / 2) - thick / 2, end - thick, rear - thick]) cube([thick, 82, 1]);
            translate([side * (half - thick / 2) - thick / 2, -26, 0]) cube([thick, 26 + back, thick]);
        }
        // What carries the shelf.
        hull() {
            held() bar([-half, half], [end - thick, end - thick + 1], [rear - thick, front + thick]);
            bar([-half, half], [-48, -24], [0, thick]);
        }
    }
    // For the cable.
    held() bar([-9, 9], [end - thick - 1, end + 20], [rear - thick - 1, front + thick + 1]);
}
