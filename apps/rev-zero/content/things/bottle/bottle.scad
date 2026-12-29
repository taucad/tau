// An empty wine bottle for 750 ml in the Bordeaux form: 75.2 mm across and 300.5 mm high.
/* [Hidden] */
$fn = 96;
// Distance from the middle and height, along the outside. Shoulder and neck are of the usual form.
outside = [
  [0, 0], [33, 0], [36.4, 1.2], [37.6, 4.5], [37.6, 172], [36.9, 181], [34.4, 190], [29.5, 198], [23, 205.5], [18, 212.5],
  [15.2, 221], [14.2, 234], [13.6, 262], [13.4, 283], [14.7, 284.5], [14.7, 299], [13.5, 300.5], [0, 300.5],
];
inside = [
  [0, 27], [6, 25], [14, 17], [24, 8], [31, 5], [34.6, 7.5], [35.5, 12], [35.5, 172], [35, 180], [32.4, 188.6], [27.6, 196.4],
  [21, 204], [15.8, 211.4], [12.6, 220.4], [11, 234], [10, 262], [9.4, 283], [9.25, 302], [0, 302],
];

color([0.16, 0.27, 0.13]) rotate_extrude() difference() {
  polygon(outside);
  polygon(inside);
  // The hollow in its foot.
  polygon([[0, -1], [27, -1], [27, 0], [17, 8], [8, 19], [0, 22]]);
}
