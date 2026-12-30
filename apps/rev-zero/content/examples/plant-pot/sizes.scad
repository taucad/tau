// What the pot and the sand agree on, in millimetres.
tall = 110;     // [70:10:160]
top = 100;      // [70:10:140]
low = 76;       // [50:2:100]
wall = 4;       // [3:1:8]
hole = 18;      // [8:2:30]
rim = 12;       // [5:1:25]
$fn = 72;

// How wide it is inside, so high above the ground.
function wide(z) = low - 2 * wall + (top - low) * z / tall;
