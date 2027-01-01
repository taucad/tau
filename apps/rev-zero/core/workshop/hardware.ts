// Bought parts at their standard sizes, and the holes they need. Every project has this file.
//
// const bolt = screw('M3', 12);                             // its head stands on Z = 0 and its shank goes down
// plate = plate.cut(screwHole('M3', 5).translate(x, y, 5));  // a hole down from the plate's top at Z = 5
// return [{ shape: plate, name: 'Plate' }, { shape: bolt.translate(x, y, 5), name: 'Screw', ...zincPlated }];
import { draw, drawCircle, drawPolysides, makeCylinder } from 'replicad';
import type { Shape3D } from 'replicad';

export type Size = 'M2' | 'M2.5' | 'M3' | 'M4' | 'M5' | 'M6' | 'M8' | 'M10' | 'M12';
export type Head = 'socket' | 'button' | 'countersunk' | 'hex';

// Diameter, pitch, clearance hole (ISO 273, medium), socket head (ISO 4762), its key, button head (ISO 7380),
// countersunk head at its sharp edge (ISO 10642), hexagon across flats and head height (ISO 4017), nut height (ISO 4032),
// washer (ISO 7089), hole for a heat-set insert and its length.
// The numbers are those of the parts in content/parts and are written from them: scripts/warehouse-check.sh --hardware. A row
// that no part has is marked and is written by hand (D734).
const sizes = {
  M2: {
    d: 2,
    pitch: 0.4,
    clear: 2.4, // by hand
    socket: [3.8, 2],
    key: 1.5,
    button: [3.5, 1.1], // by hand
    sunk: 4, // by hand
    hex: 4,
    head: 1.4, // by hand
    nut: 1.6,
    washer: [5, 0.3],
    insert: [3.2, 4],
  },
  'M2.5': {
    d: 2.5,
    pitch: 0.45,
    clear: 2.9, // by hand
    socket: [4.5, 2.5],
    key: 2,
    button: [4.7, 1.4], // by hand
    sunk: 5, // by hand
    hex: 5,
    head: 1.7, // by hand
    nut: 2,
    washer: [6, 0.5],
    insert: [4, 5.7],
  },
  M3: {
    d: 3,
    pitch: 0.5,
    clear: 3.4, // by hand
    socket: [5.5, 3],
    key: 2.5,
    button: [5.7, 1.65],
    sunk: 6.72,
    hex: 5.5,
    head: 2,
    nut: 2.4,
    washer: [7, 0.5],
    insert: [4, 5.7],
  },
  M4: {
    d: 4,
    pitch: 0.7,
    clear: 4.5, // by hand
    socket: [7, 4],
    key: 3,
    button: [7.6, 2.2],
    sunk: 8.96,
    hex: 7,
    head: 2.8,
    nut: 3.2,
    washer: [9, 0.8],
    insert: [5.6, 8.1],
  },
  M5: {
    d: 5,
    pitch: 0.8,
    clear: 5.5, // by hand
    socket: [8.5, 5],
    key: 4,
    button: [9.5, 2.75],
    sunk: 11.2,
    hex: 8,
    head: 3.5,
    nut: 4.7,
    washer: [10, 1],
    insert: [6.4, 9.5],
  },
  M6: {
    d: 6,
    pitch: 1,
    clear: 6.6, // by hand
    socket: [10, 6],
    key: 5,
    button: [10.5, 3.3],
    sunk: 13.44,
    hex: 10,
    head: 4,
    nut: 5.2,
    washer: [12, 1.6],
    insert: [8, 12.7],
  },
  M8: {
    d: 8,
    pitch: 1.25,
    clear: 9, // by hand
    socket: [13, 8],
    key: 6,
    button: [14, 4.4],
    sunk: 17.92,
    hex: 13,
    head: 5.3,
    nut: 6.8,
    washer: [16, 1.6],
    insert: [9.6, 12.7], // by hand
  },
  M10: {
    d: 10,
    pitch: 1.5,
    clear: 11, // by hand
    socket: [16, 10],
    key: 8,
    button: [17.5, 5.5],
    sunk: 22.4,
    hex: 16,
    head: 6.4,
    nut: 8.4,
    washer: [20, 2],
    insert: [12, 12.7], // by hand
  },
  M12: {
    d: 12,
    pitch: 1.75,
    clear: 13.5, // by hand
    socket: [18, 12],
    key: 10,
    button: [21, 6.6],
    sunk: 26.88,
    hex: 18,
    head: 7.5,
    nut: 10.8,
    washer: [24, 2.5],
    insert: [14, 15], // by hand
  },
} as const;

const of = (size: Size): (typeof sizes)[Size] => {
  const found = sizes[size];
  if (!found) {
    throw new Error(`There is no ${String(size)} here. There are ${Object.keys(sizes).join(', ')}`);
  }
  return found;
};
const hexagon = (flats: number) => drawPolysides(flats / Math.sqrt(3), 6);

/** The standard's numbers for a size, in millimetres. */
export const standard = of;

/** A screw. Its head stands on Z = 0, or is let in below it when countersunk, and `length` goes down from there. The thread
 * is drawn as its core would be hidden: a plain shank with a pointed end. */
export const screw = (size: Size, length: number, head: Head = 'socket'): Shape3D => {
  const s = of(size);
  const r = s.d / 2;
  const tip = s.pitch * 0.8;
  const down = (pen: ReturnType<typeof draw>) =>
    pen
      .lineTo([r, -length + tip])
      .lineTo([r - tip, -length])
      .lineTo([0, -length])
      .close();
  if (head === 'countersunk') {
    const wide = s.sunk / 2;
    const body = down(
      draw([0, 0])
        .lineTo([wide, 0])
        .lineTo([r, r - wide]),
    );
    const key = hexagon(s.key * 0.8)
      .sketchOnPlane('XY', -s.d * 0.35)
      .extrude(s.d);
    return body
      .sketchOnPlane('XZ')
      .revolve()
      .cut(key as Shape3D) as Shape3D;
  }
  if (head === 'hex') {
    const shank = down(draw([0, 0.01]).lineTo([r, 0.01]))
      .sketchOnPlane('XZ')
      .revolve() as Shape3D;
    const top = hexagon(s.hex).sketchOnPlane('XY').extrude(s.head) as Shape3D;
    // The corners of a real one are turned off at 30 degrees.
    const wide = s.hex / Math.sqrt(3);
    const turned = draw([0, 0])
      .lineTo([wide + 0.1, 0])
      .lineTo([wide + 0.1, s.head - (wide + 0.1 - s.hex * 0.475) * 0.577]);
    const cone = turned
      .lineTo([s.hex * 0.475, s.head])
      .lineTo([0, s.head])
      .close()
      .sketchOnPlane('XZ')
      .revolve() as Shape3D;
    return top.intersect(cone).fuse(shank) as Shape3D;
  }
  const [wide, high] = [
    (head === 'button' ? s.button[0] : s.socket[0]) / 2,
    head === 'button' ? s.button[1] : s.socket[1],
  ];
  const edge = s.d * 0.08;
  const top =
    head === 'button'
      ? draw([0, high])
          .lineTo([wide * 0.45, high])
          .threePointsArcTo([wide, high * 0.15], [wide * 0.84, high * 0.68])
      : draw([0, high])
          .lineTo([wide - edge, high])
          .lineTo([wide, high - edge]);
  const body = down(top.lineTo([wide, 0]).lineTo([r, 0]));
  const flats = head === 'button' ? s.key * 0.8 : s.key;
  const key = hexagon(flats)
    .sketchOnPlane('XY', high * (head === 'button' ? 0.35 : 0.5))
    .extrude(high);
  return body
    .sketchOnPlane('XZ')
    .revolve()
    .cut(key as Shape3D) as Shape3D;
};

/** A hexagon nut standing on Z = 0. */
export const nut = (size: Size): Shape3D => {
  const s = of(size);
  const wide = s.hex / Math.sqrt(3) + 0.1;
  const drop = (wide - s.hex * 0.475) * 0.577;
  const cone = draw([0, 0])
    .lineTo([s.hex * 0.475, 0])
    .lineTo([wide, drop])
    .lineTo([wide, s.nut - drop])
    .lineTo([s.hex * 0.475, s.nut]);
  return hexagon(s.hex)
    .cut(drawCircle(s.d / 2))
    .sketchOnPlane('XY')
    .extrude(s.nut)
    .intersect(cone.lineTo([0, s.nut]).close().sketchOnPlane('XZ').revolve() as Shape3D) as Shape3D;
};

/** A plain washer lying on Z = 0. */
export const washer = (size: Size): Shape3D => {
  const s = of(size);
  return drawCircle(s.washer[0] / 2)
    .cut(drawCircle(s.d / 2 + 0.1 * Math.sqrt(s.d) * 0.6))
    .sketchOnPlane('XY')
    .extrude(s.washer[1]) as Shape3D;
};

/** What to cut for a screw: down from Z = 0 through `depth`. A `socket` or `button` head sinks in as deep as it is high, a
 * `countersunk` one lies flush, and without a head it is a plain hole. */
export const screwHole = (size: Size, depth: number, head?: Head): Shape3D => {
  const s = of(size);
  const r = s.clear / 2;
  const over = 0.5;
  const start = draw([0, over]);
  const wide =
    head === 'countersunk'
      ? s.sunk / 2 + 0.2
      : head
        ? (head === 'button' ? s.button[0] : head === 'hex' ? s.hex * 1.3 : s.socket[0]) / 2 + 0.4
        : r;
  const high = head === 'button' ? s.button[1] : head === 'hex' ? s.head : s.socket[1];
  const top =
    head === 'countersunk'
      ? start
          .lineTo([wide, over])
          .lineTo([wide, 0])
          .lineTo([r, r - wide])
      : head
        ? start.lineTo([wide, over]).lineTo([wide, -high]).lineTo([r, -high])
        : start.lineTo([r, over]);
  return top
    .lineTo([r, -depth - over])
    .lineTo([0, -depth - over])
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** What to cut for a thread in metal: the drilled hole down from Z = 0, with its bevel at the top and its cone at the end. */
export const tappedHole = (size: Size, depth: number): Shape3D => {
  const s = of(size);
  const r = (s.d - s.pitch) / 2;
  const mouth = s.d / 2 + 0.1;
  return draw([0, 0.5])
    .lineTo([mouth, 0.5])
    .lineTo([mouth, 0])
    .lineTo([r, r - mouth])
    .lineTo([r, -depth])
    .lineTo([0, -depth - r * 0.6])
    .close()
    .sketchOnPlane('XZ')
    .revolve() as Shape3D;
};

/** What to cut in a printed part for a threaded brass insert that is melted in, down from Z = 0. */
export const insertHole = (size: Size): Shape3D => {
  const [wide, long] = of(size).insert;
  return makeCylinder(wide / 2, long + 1.5, [0, 0, -long - 1], [0, 0, 1]);
};
