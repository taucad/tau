// Outer width (in)
width = 4; // [2:8]
// How far it leans back (°)
lean = 30; // [0:45]

/* [Hidden] */
// rise (in)
rise = width * sin(lean);
cube([width, 1, rise]);
