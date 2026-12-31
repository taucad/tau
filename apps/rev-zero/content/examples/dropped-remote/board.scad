// 1.6 mm thick, as most are. It is as long as the shell is inside, but for a millimetre at each end.
long = 144;    // [100:1:190]
wide = 36;     // [20:1:60]
thick = 1.6;   // [0.8:0.2:3.2]
$fn = 48;

linear_extrude(thick) offset(r = 9) square([long - 18, wide - 18], center = true);
