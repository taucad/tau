// What the phones have in common. Lying on its back with the screen up, its lowest point on the ground, its lower end
// towards the front. Sizes in millimetres. Places on the back count from its upper left corner, as seen from behind.

// A smooth line through points, `n` steps between two.
function smooth(p, n = 4) = [
  for (i = [0 : len(p) - 2])
    let (a = p[max(i - 1, 0)], b = p[i], c = p[i + 1], d = p[min(i + 2, len(p) - 1)])
      for (s = [0 : n - 1])
        let (t = s / n) 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t),
  p[len(p) - 1],
];
function unit2(v) = v / norm(v);
function turned(p, by) = [for (i = [0 : len(p) - 1]) p[(i + by + len(p)) % len(p)]];

// The outline with one measured corner in all four places, counterclockwise.
function outline(w, l, corner) =
  let (c = [for (p = smooth(corner)) [max(p[0], 0), max(p[1], 0)]], back = [for (i = [len(c) - 1 : -1 : 0]) c[i]], x = w / 2, y = l / 2)
    concat(
      [for (p = c) [-x + p[0], -y + p[1]]], [for (p = back) [x - p[0], -y + p[1]]],
      [for (p = c) [x - p[0], y - p[1]]], [for (p = back) [-x + p[0], y - p[1]]]
    );
// The same outline moved inwards.
function inwards(p, by) =
  let (before = turned(p, -1), after = turned(p, 1))
    [for (i = [0 : len(p) - 1]) let (d = unit2(after[i] - before[i])) p[i] + by * [-d[1], d[0]]];
function rounded(box, r, n = 10) =
  let (at = [[box[2] - r, box[1] + r, -90], [box[2] - r, box[3] - r, 0], [box[0] + r, box[3] - r, 90], [box[0] + r, box[1] + r, 180]])
    [for (c = at) for (i = [0 : n]) let (a = c[2] + 90 * i / n) [c[0] + r * cos(a), c[1] + r * sin(a)]];

// A solid through outlines of the same number of points, from the lowest to the highest.
module skin_of(layers) {
  n = len(layers[0][1]);
  points = [for (layer = layers) for (p = layer[1]) [p[0], p[1], layer[0]]];
  polyhedron(points, concat(
    [[for (i = [0 : n - 1]) i]], [[for (i = [n - 1 : -1 : 0]) (len(layers) - 1) * n + i]],
    [for (k = [0 : len(layers) - 2]) for (i = [0 : n - 1]) let (j = (i + 1) % n) each [
      [k * n + i, (k + 1) * n + j, k * n + j], [k * n + i, (k + 1) * n + i, (k + 1) * n + j],
    ]]
  ), convexity = 6);
}

// `edge`: how far the side lies inwards at each height over the middle, from the back to the front.
// `buttons`: side (-1 left, 1 right, screen towards you), distance of the middle from the upper end, half its length,
// its width, how far it stands out. `plateau`: outer and inner box on the back, their corners, and its height.
// `lenses`: place, diameter and height over the back. `spots`: place and diameter of flash and sensors.
module phone(size, corner, edge, glass, screen, island, back, buttons, plateau, lenses, spots, port) {
  w = size[0];
  l = size[1];
  t = size[2];
  body = outline(w, l, corner);
  lift = t / 2 + max([for (lens = lenses) lens[3]]);
  function behind(x, y) = [w / 2 - x, l / 2 - y];
  function box_behind(b) = [w / 2 - b[2], l / 2 - b[3], w / 2 - b[0], l / 2 - b[1]];
  module plate(p, z, thick) { translate([0, 0, z]) linear_extrude(thick) polygon(p); }
  module window(box, r, z, thick) { plate(rounded(box_behind(box), r), z, thick); }
  front = inwards(body, (w - glass) / 2);
  seen = rounded([-screen[0] / 2, -screen[1] / 2, screen[0] / 2, screen[1] / 2], screen[2]);

  translate([0, 0, lift]) {
    color("#8d9095") {
      difference() {
        skin_of([for (e = edge) [e[1], inwards(body, e[0])]]);
        plate(front, t / 2 - 0.7, 1);
        window(back[0], back[1], -t / 2 - 0.5, 1);
        // Where the cable goes in.
        translate([0, -l / 2, 0]) rotate([90, 0, 0]) translate([0, 0, -6]) linear_extrude(7) hull() for (s = [-1, 1])
          translate([s * (port[0] - port[1]) / 2, 0]) circle(d = port[1], $fn = 24);
      }
      for (b = buttons) translate([b[0] * (w / 2 - 0.6), l / 2 - b[1], 0]) rotate([0, b[0] * 90, 0]) linear_extrude(0.6 + b[4]) hull()
        for (s = [-1, 1]) translate([0, s * (b[2] - b[3] / 2)]) circle(d = b[3], $fn = 24);
    }
    color("#050608") difference() {
      plate(front, t / 2 - 0.7, 0.7);
      plate(seen, t / 2 - 0.3, 1);
    }
    color("#1a1d24") difference() {
      plate(seen, t / 2 - 0.3, 0.3);
      translate([0, l / 2 - island[2], t / 2 - 1]) linear_extrude(2) hull() for (s = [-1, 1])
        translate([s * (island[0] - island[1]) / 2, 0]) circle(d = island[1], $fn = 32);
    }
    color("#050608") translate([0, l / 2 - island[2], t / 2 - 0.3]) linear_extrude(0.3) hull() for (s = [-1, 1])
      translate([s * (island[0] - island[1]) / 2, 0]) circle(d = island[1], $fn = 32);
    color("#4a4e55") {
      window(back[0], back[1], -t / 2, 0.5);
      // It flares where it meets the back.
      outer = box_behind(plateau[0]);
      inner = box_behind(plateau[1]);
      h = plateau[4];
      skin_of(concat(
        [for (f = [1 : -0.125 : 0]) let (s = f >= 0.99 ? 1 : sqrt(1 - (1 - f) * (1 - f))) [
          -t / 2 - f * h, rounded(outer + s * (inner - outer), plateau[2] + s * (plateau[3] - plateau[2])),
        ]],
        [[-t / 2 + 0.4, rounded(outer, plateau[2])]]
      ));
    }
    color("#101216") for (lens = lenses) translate(concat(behind(lens[0], lens[1]), [-t / 2 - lens[3]])) {
      cylinder(d1 = lens[2] - 0.6, d2 = lens[2], h = 0.3, $fn = 64);
      translate([0, 0, 0.3]) cylinder(d = lens[2], h = lens[3] - 0.3, $fn = 64);
    }
    color("#d9d4c6") for (spot = spots) translate(concat(behind(spot[0], spot[1]), [-t / 2 - spot[3] - 0.1])) cylinder(d = spot[2], h = 0.5, $fn = 40);
  }
}
