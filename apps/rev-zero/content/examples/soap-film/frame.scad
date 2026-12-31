// The film is at rest where it meets the frame.
linear_extrude(2) difference() { square(108, center = true); square(100, center = true); }
translate([-4, -120, 0]) cube([8, 67, 2]);
