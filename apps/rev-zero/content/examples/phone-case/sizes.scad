// The phone, and what the case leaves round it. The case and the phone both read this.
phone_width = 71.6;
phone_length = 147.6;
phone_depth = 7.8;
corner = 10;
edge = 1.5;
gap = 0.1;

module outline(grow) {
    offset(r = corner + grow, $fn = 64) square([phone_width - 2 * corner, phone_length - 2 * corner], center = true);
}
