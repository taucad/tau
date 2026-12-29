// Half of the spring, which goes with one jaw: its turns round the hinge, and a leg that holds the jaw from outside.
side = 1; // [-1, 1]
$fn = 16;
wire = 1.5;
r = 3;
turns = 3;
pitch = 1.75;

module bead(p) { translate(p) sphere(d = wire); }
module run(points) { for (i = [1:len(points) - 1]) hull() { bead(points[i - 1]); bead(points[i]); } }

// The two halves meet in the middle and lie over each other for a tenth of a turn, so that no gap opens.
function wound(a) = [r * cos(a) * side, side * (a / 360 - 0.05) * pitch, r * sin(a)];
last = turns * 360 + 90;

run([for (a = [0:15:last]) wound(a)]);
end = wound(last);
y = side * 6.4;
run([end, [side * 3, y, 2.4], [side * 8, y, -9], [side * 8.7, y, -11]]);
run([[side * 8.7, y, -11], [side * 8.7, -side * 4, -11]]);
