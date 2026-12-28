/**
 * The breadboard view: the circuit built on solderless breadboards, drawn from above at true size.
 *
 * - The layout ({@link layoutBreadboard}) decides where every leg and wire goes; this module only draws it. Every
 *   dimension is the real part's in millimetres: the BB830's body, 2.54 mm grid and 7.62 mm channel, a quarter-watt
 *   resistor's 6.3 × 2.4 mm body with its IEC 60062 colour code, a 5 mm LED's dome and flat, a DIP's 6.35 mm body
 *   between rows e and f, 22 AWG jumper wire.
 * - Parts are shaded as the 3D board's materials read: cylinders across their axis, domes from a top-left light,
 *   metal leads and tin terminals with a highlight, epoxy with a satin edge; each part and wire casts a soft shadow.
 * - Each part carries a label with its designator and value (`labels`, on by default) placed clear of other labels,
 *   and each rail is labelled with its net at the board's right end, so the view reads without the schematic.
 * - The scale is declared as the PCB view declares it: board millimetres to SVG pixels, with physical stroke widths, so
 *   the viewer's grid, readout and zoom measure the real board.
 */

import { resistorBandColors } from '#engine/resistor-bands.js';
import type { BandColor } from '#engine/resistor-bands.js';
import {
  boardGap,
  boardOrigin,
  bodyCentre,
  breadboardConnectivity,
  breakoutMargin,
  electrolyticDiameter,
  expectedConnectivity,
  holePosition,
  layoutBreadboard,
  pitch,
  railPolarity,
  threeLegSide,
} from '#engine/breadboard-layout.js';
import type { BreadboardLayout, Hole, PlacedPart, Supply, WireColor } from '#engine/breadboard-layout.js';

/** The breadboard view's options, as the kernel's `breadboardViewOptionsSchema` declares them. */
export type BreadboardViewOptions = {
  labels?: boolean | undefined;
};

/** SVG pixels per millimetre. */
const scale = 10;

type Point = { x: number; y: number };

const fmt = (value: number): string => (Math.round(value * 1000) / 1000).toString();

const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * A Helvetica text's width estimate in ems: capitals and wide letters about 0.7 em, digits and lower case less, narrow
 * letters and punctuation about 0.3 em.
 */
const textWidth = (text: string, weight = 1): number => {
  let width = 0;
  for (const character of text) {
    width += /[MWmw@%]/u.test(character)
      ? 0.86
      : /[ijlIft.,:;'!|() -]/u.test(character)
        ? 0.3
        : /[A-Z]/u.test(character)
          ? 0.7
          : /[\d#$?_kµΩ]/u.test(character)
            ? 0.58
            : 0.53;
  }
  return width * weight;
};

/** IEC 60062 band colours as printed on a carbon-film body. */
const bandColor: Record<BandColor, string> = {
  black: '#1b1b1b',
  brown: '#6e3b1f',
  red: '#c9232b',
  orange: '#e9741d',
  yellow: '#f2d01c',
  green: '#2f8a3b',
  blue: '#2457b5',
  violet: '#7b3fa1',
  grey: '#8b8b8b',
  white: '#f3f3f1',
  gold: '#b8902f',
  silver: '#b9bcc0',
};

/**
 * 22 AWG solid-core insulation colours, picked to stay apart for red-green colour blindness and to stand off the white
 * board, each with a darker edge that outlines it against the board and against other wires.
 */
const wireColor: Record<WireColor, { base: string; edge: string }> = {
  red: { base: '#d32a2a', edge: '#8e1515' },
  black: { base: '#2a2a2c', edge: '#0c0c0d' },
  yellow: { base: '#f1c419', edge: '#8a6d00' },
  green: { base: '#20a878', edge: '#11664a' },
  orange: { base: '#ef6f10', edge: '#9a4204' },
  blue: { base: '#1f4fa8', edge: '#0f2a62' },
  purple: { base: '#a55cc9', edge: '#653085' },
  brown: { base: '#5e3a1c', edge: '#2e1a09' },
};

/** The stroke width of a wire's insulation edge, and of its insulation, in millimetres. */
const insulationWidth = [1.8, 1.4] as const;

/** LED epoxy colours by tscircuit's `color`. */
const ledColor = (color: string | undefined): { epoxy: string; glow: string } => {
  const name = (color ?? 'red').toLowerCase();
  const table: Record<string, { epoxy: string; glow: string }> = {
    red: { epoxy: '#d81f26', glow: '#ff7a6e' },
    green: { epoxy: '#1fae3c', glow: '#8ef59a' },
    blue: { epoxy: '#2563eb', glow: '#8fb4ff' },
    yellow: { epoxy: '#f2c90f', glow: '#fff1a0' },
    orange: { epoxy: '#f97316', glow: '#ffc08a' },
    white: { epoxy: '#e9edf2', glow: '#ffffff' },
    purple: { epoxy: '#8b3fd9', glow: '#d3a6ff' },
    pink: { epoxy: '#ec4899', glow: '#ffb0d6' },
  };
  return table[name] ?? (/^#[\da-f]{6}$/iu.test(name) ? { epoxy: name, glow: '#ffffff' } : table['red']!);
};

const holeAt = (layout: BreadboardLayout, hole: Hole): Point => holePosition(layout.spec, hole);

const midpoint = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

const angleOf = (a: Point, b: Point): number => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;

const distanceOf = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);

/** A square of half-size `half` with corner radius `radius` centred on `centre`, as one closed subpath. */
const roundedSquare = (centre: Point, [half, radius]: readonly [number, number]): string => {
  const side = fmt(2 * (half - radius));
  const arc = (dx: number, dy: number): string => `a${fmt(radius)} ${fmt(radius)} 0 0 1 ${fmt(dx)} ${fmt(dy)}`;
  return (
    `M${fmt(centre.x - half + radius)} ${fmt(centre.y - half)}h${side}${arc(radius, radius)}v${side}` +
    `${arc(-radius, radius)}h-${side}${arc(-radius, -radius)}v-${side}${arc(radius, -radius)}z`
  );
};

/**
 * Shared paint: gradients only. No `<use>`, `<symbol>` or filter primitives: the viewer sanitizes drawings with
 * DOMPurify's SVG profile, which strips them, and an element whose filter lost its primitives is not painted at all.
 */
const defs = (): string => `<defs>
<linearGradient id="bb-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfbf8"/><stop offset="1" stop-color="#ecebe4"/></linearGradient>
<linearGradient id="bb-channel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfcdc4"/><stop offset="0.35" stop-color="#e2e0d8"/><stop offset="1" stop-color="#d8d6cd"/></linearGradient>
<linearGradient id="bb-cyl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.32"/><stop offset="0.22" stop-color="#fff" stop-opacity="0.55"/><stop offset="0.42" stop-color="#fff" stop-opacity="0.08"/><stop offset="0.78" stop-color="#000" stop-opacity="0.12"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
<linearGradient id="bb-cyl-v" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.3"/><stop offset="0.2" stop-color="#fff" stop-opacity="0.28"/><stop offset="0.45" stop-color="#fff" stop-opacity="0.04"/><stop offset="1" stop-color="#000" stop-opacity="0.4"/></linearGradient>
<linearGradient id="bb-metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8d9298"/><stop offset="0.3" stop-color="#f1f3f5"/><stop offset="0.6" stop-color="#b8bdc3"/><stop offset="1" stop-color="#7d8288"/></linearGradient>
<linearGradient id="bb-metal-flat" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef0f2"/><stop offset="0.5" stop-color="#c3c8ce"/><stop offset="1" stop-color="#9aa0a7"/></linearGradient>
<linearGradient id="bb-epoxy" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#35363a"/><stop offset="0.12" stop-color="#232427"/><stop offset="0.88" stop-color="#1a1b1d"/><stop offset="1" stop-color="#0d0d0e"/></linearGradient>
<linearGradient id="bb-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fbe7a1"/><stop offset="0.5" stop-color="#d7a93a"/><stop offset="1" stop-color="#9c7419"/></linearGradient>
<radialGradient id="bb-alu" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#f2f4f6"/><stop offset="0.6" stop-color="#c4c9cf"/><stop offset="1" stop-color="#8c939b"/></radialGradient>
<radialGradient id="bb-knob" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stop-color="#4a4b50"/><stop offset="0.7" stop-color="#1d1e21"/><stop offset="1" stop-color="#0b0b0c"/></radialGradient>
</defs>`;

/** The printed legend's ink: dark enough to read against the white plastic. */
const legendColor = '#66655e';

/** Where a board's printed column numbers and row letters sit, so labels keep off them. */
const legendPoints = (layout: BreadboardLayout, board: number): Point[] => {
  const { spec } = layout;
  const at = (column: number, row: number): Point => holePosition(spec, { board, kind: 'strip', column, row });
  const points: Point[] = [];
  for (let column = 1; column <= spec.columns; column++) {
    if (column === 1 || column % 5 === 0) {
      points.push({ x: at(column, 0).x, y: at(column, 0).y - 1.8 }, { x: at(column, 9).x, y: at(column, 9).y + 1.8 });
    }
  }
  for (let row = 0; row < 10; row++) {
    points.push({ x: at(1, row).x - 2.2, y: at(1, row).y }, { x: at(spec.columns, row).x + 2.2, y: at(1, row).y });
  }
  return points;
};

/** A hole's printed name: `a12` (on a lower board `B2 a12`), or a rail's side and polarity. */
const holeName = (layout: BreadboardLayout, hole: Hole): string => {
  const board = layout.boards > 1 ? `B${hole.board + 1} ` : '';
  if (hole.kind === 'strip') {
    return `${board}${'abcdefghij'[hole.row]!}${hole.column}`;
  }
  return `${board}${hole.rail < 2 ? 'top' : 'bottom'} ${railPolarity[hole.rail] === '+' ? '+' : '−'} rail by column ${Math.round(hole.column)}`;
};

/**
 * Spots for a polarised part's `+` in the gaps around its positive hole, best first: diagonally out from the hole away
 * from the other leg and the body, then straight out across the legs, then along them.
 */
const plusSpots = (hole: Point, [other, body]: readonly [Point, Point]): Point[] => {
  const length = distanceOf(hole, other) || 1;
  const away = { x: (hole.x - other.x) / length, y: (hole.y - other.y) / length };
  // Across the legs, on the side away from the body.
  let across = { x: -away.y, y: away.x };
  if ((body.x - hole.x) * across.x + (body.y - hole.y) * across.y > 0) {
    across = { x: -across.x, y: -across.y };
  }
  const half = pitch / 2;
  return [
    [1, 1],
    [0, 1],
    [1, 0],
    [1, -1],
  ].map(([along, out]) => ({
    x: hole.x + (away.x * along! + across.x * out!) * half,
    y: hole.y + (away.y * along! + across.y * out!) * half,
  }));
};

/** The `+` beside each LED's anode and electrolytic's positive hole, at the spot clearest of bodies and wires. */
const polarityMarks = (
  layout: BreadboardLayout,
  drawn: ReadonlyArray<{ part: PlacedPart; body: Footprint }>,
): Point[] =>
  drawn
    .filter(({ part }) => (part.kind === 'led' || part.kind === 'electrolytic') && part.legs.length === 2)
    .map(({ part }) => {
      const [a, b] = [holeAt(layout, part.legs[0]!.hole), holeAt(layout, part.legs[1]!.hole)];
      const spots = plusSpots(a, [b, radialCentre(part, [a, b])]);
      const score = (spot: Point, order: number): number =>
        drawn.filter(
          ({ body }) =>
            Math.abs(spot.x - body.center.x) < body.halfWidth + 0.5 &&
            Math.abs(spot.y - body.center.y) < body.halfHeight + 0.5,
        ).length *
          100 +
        layout.wires.filter((wire) =>
          wire.path.slice(1).some((point, at) => {
            const start = wire.path[at]!;
            return (
              spot.x > Math.min(start.x, point.x) - 0.9 &&
              spot.x < Math.max(start.x, point.x) + 0.9 &&
              spot.y > Math.min(start.y, point.y) - 0.9 &&
              spot.y < Math.max(start.y, point.y) + 0.9
            );
          }),
        ).length *
          10 +
        order;
      return spots.toSorted((x, y) => score(x, spots.indexOf(x)) - score(y, spots.indexOf(y)))[0]!;
    });

/** A small bold red `+` beside a polarised part's positive hole. */
const plusMark = (at: Point): string =>
  `<text class="bb-polarity" x="${fmt(at.x)}" y="${fmt(at.y + 0.42)}" font-size="1.25" font-weight="800" text-anchor="middle" fill="#c62828" stroke="#fff" stroke-width="0.3" paint-order="stroke" font-family="Helvetica, Arial, sans-serif">+</text>`;

/** One breadboard's body, channel, rails, holes and printed legend. */
const drawBoard = (layout: BreadboardLayout, board: number): string => {
  const { spec } = layout;
  const origin = boardOrigin(spec, board);
  const out: string[] = [];
  out.push(
    `<g class="breadboard" data-board="${board}" data-model="${spec.name}">`,
    // A soft shadow drawn as offset translucent copies (no filter: see `defs`).
    `<rect x="${fmt(origin.x - 0.3)}" y="${fmt(origin.y + 0.5)}" width="${fmt(spec.width + 0.6)}" height="${fmt(spec.height + 0.9)}" rx="1.8" fill="#000" fill-opacity="0.06"/>`,
    `<rect x="${fmt(origin.x)}" y="${fmt(origin.y + 0.6)}" width="${fmt(spec.width)}" height="${fmt(spec.height + 0.3)}" rx="1.4" fill="#000" fill-opacity="0.1"/>`,
    `<rect x="${fmt(origin.x)}" y="${fmt(origin.y)}" width="${fmt(spec.width)}" height="${fmt(spec.height)}" rx="1.4" fill="url(#bb-body)" stroke="#c9c7bd" stroke-width="0.25"/>`,
    `<rect x="${fmt(origin.x + 0.45)}" y="${fmt(origin.y + 0.45)}" width="${fmt(spec.width - 0.9)}" height="${fmt(spec.height - 0.9)}" rx="1.1" fill="none" stroke="#fff" stroke-opacity="0.8" stroke-width="0.25"/>`,
  );
  const rowY = (row: number): number => holePosition(spec, { board, kind: 'strip', column: 1, row }).y;
  const railY = (rail: number): number => holePosition(spec, { board, kind: 'rail', rail, column: 1 }).y;
  const firstX = holePosition(spec, {
    board,
    kind: 'strip',
    column: 1,
    row: 0,
  }).x;
  const lastX = holePosition(spec, {
    board,
    kind: 'strip',
    column: spec.columns,
    row: 0,
  }).x;
  // The channel between rows e and f, and the grooves that set the rails apart.
  const channelTop = rowY(4) + 1.75;
  const channelBottom = rowY(5) - 1.75;
  out.push(
    `<rect x="${fmt(origin.x + 0.9)}" y="${fmt(channelTop)}" width="${fmt(spec.width - 1.8)}" height="${fmt(channelBottom - channelTop)}" rx="0.4" fill="url(#bb-channel)"/>`,
    `<line x1="${fmt(origin.x + 0.9)}" y1="${fmt(channelTop + 0.12)}" x2="${fmt(origin.x + spec.width - 0.9)}" y2="${fmt(channelTop + 0.12)}" stroke="#b9b7ad" stroke-width="0.22"/>`,
  );
  for (const y of [(railY(1) + rowY(0)) / 2, (rowY(9) + railY(2)) / 2]) {
    out.push(
      `<line x1="${fmt(origin.x + 0.9)}" y1="${fmt(y)}" x2="${fmt(origin.x + spec.width - 0.9)}" y2="${fmt(y)}" stroke="#d3d1c7" stroke-width="0.35"/>`,
      `<line x1="${fmt(origin.x + 0.9)}" y1="${fmt(y + 0.28)}" x2="${fmt(origin.x + spec.width - 0.9)}" y2="${fmt(y + 0.28)}" stroke="#fff" stroke-width="0.2"/>`,
    );
  }
  // Rail stripes: red beside each + rail and blue beside each − rail, on the side away from the other rail.
  const railFirst =
    holePosition(spec, {
      board,
      kind: 'rail',
      rail: 0,
      column: spec.railColumns[0]!,
    }).x - 1.6;
  const railLast =
    holePosition(spec, {
      board,
      kind: 'rail',
      rail: 0,
      column: spec.railColumns.at(-1)!,
    }).x + 1.6;
  for (const rail of [0, 1, 2, 3]) {
    const outward = rail === 0 || rail === 2 ? -1 : 1;
    const y = railY(rail) + outward * 1.55;
    const color = railPolarity[rail] === '+' ? '#d0312d' : '#2a5db0';
    out.push(
      `<line x1="${fmt(railFirst)}" y1="${fmt(y)}" x2="${fmt(railLast)}" y2="${fmt(y)}" stroke="${color}" stroke-width="0.4" stroke-linecap="round"/>`,
    );
    for (const x of [railFirst - 1.7, railLast + 1.7]) {
      out.push(
        `<text x="${fmt(x)}" y="${fmt(railY(rail) + 0.62)}" font-size="1.9" font-weight="700" text-anchor="middle" fill="${color}" font-family="Helvetica, Arial, sans-serif">${railPolarity[rail] === '+' ? '+' : '−'}</text>`,
      );
    }
  }
  // Holes: every hole's socket, opening and inner shadow as three compound paths, drawn in place.
  const holes: Point[] = [];
  for (let column = 1; column <= spec.columns; column++) {
    for (let row = 0; row < 10; row++) {
      holes.push(holePosition(spec, { board, kind: 'strip', column, row }));
    }
  }
  for (const rail of [0, 1, 2, 3]) {
    for (const column of spec.railColumns) {
      holes.push(holePosition(spec, { board, kind: 'rail', rail, column }));
    }
  }
  out.push(
    `<path class="bb-holes" d="${holes.map((hole) => roundedSquare(hole, [0.68, 0.22])).join('')}" fill="#d6d4cb"/>`,
    `<path d="${holes.map((hole) => roundedSquare(hole, [0.5, 0.1])).join('')}" fill="#2c2c2b"/>`,
    `<path d="${holes.map(({ x, y }) => `M${fmt(x - 0.5)} ${fmt(y + 0.5)}V${fmt(y - 0.5)}H${fmt(x + 0.5)}`).join('')}" fill="none" stroke="#000" stroke-opacity="0.55" stroke-width="0.14"/>`,
  );
  // Printed legend: column numbers every fifth column (and the first), row letters at both ends.
  const legend = `font-family="Helvetica, Arial, sans-serif" fill="${legendColor}"`;
  for (let column = 1; column <= spec.columns; column++) {
    if (column !== 1 && column % 5 !== 0) {
      continue;
    }
    const { x } = holePosition(spec, { board, kind: 'strip', column, row: 0 });
    out.push(
      `<text x="${fmt(x)}" y="${fmt(rowY(0) - 1.35)}" font-size="1.25" text-anchor="middle" ${legend}>${column}</text>`,
      `<text x="${fmt(x)}" y="${fmt(rowY(9) + 2.25)}" font-size="1.25" text-anchor="middle" ${legend}>${column}</text>`,
    );
  }
  for (let row = 0; row < 10; row++) {
    const letter = 'abcdefghij'[row]!;
    out.push(
      `<text x="${fmt(firstX - 2.2)}" y="${fmt(rowY(row) + 0.45)}" font-size="1.3" text-anchor="middle" ${legend}>${letter}</text>`,
      `<text x="${fmt(lastX + 2.2)}" y="${fmt(rowY(row) + 0.45)}" font-size="1.3" text-anchor="middle" ${legend}>${letter}</text>`,
    );
  }
  out.push('</g>');
  return out.join('');
};

/** A tinned lead from a hole to a point on a body: base stroke with a highlight, and its end in the hole. */
const lead = (from: Point, to: Point, width = 0.55): string =>
  `<g class="bb-lead"><circle cx="${fmt(from.x)}" cy="${fmt(from.y)}" r="${fmt(width * 0.62)}" fill="#55595e"/>` +
  `<line x1="${fmt(from.x)}" y1="${fmt(from.y)}" x2="${fmt(to.x)}" y2="${fmt(to.y)}" stroke="#8f949a" stroke-width="${fmt(width)}" stroke-linecap="round"/>` +
  `<line x1="${fmt(from.x)}" y1="${fmt(from.y)}" x2="${fmt(to.x)}" y2="${fmt(to.y)}" stroke="#eef0f2" stroke-width="${fmt(width * 0.38)}" stroke-linecap="round"/></g>`;

/** Body extents in the part's local frame (x along its axis), used to keep labels clear. */
type Footprint = { center: Point; halfWidth: number; halfHeight: number };

type Drawn = { svg: string; body: Footprint };

const group = (center: Point, angle: number, content: string): string =>
  `<g transform="translate(${fmt(center.x)} ${fmt(center.y)}) rotate(${fmt(angle)})">${content}</g>`;

/** An axial body between two legs: resistor, diode, inductor or fuse. */
const drawAxial = (part: PlacedPart, a: Point, b: Point): Drawn => {
  const center = midpoint(a, b);
  const angle = angleOf(a, b);
  const length = distanceOf(a, b);
  const body: Record<string, { length: number; diameter: number; fill: string; caps?: string }> = {
    resistor: { length: 6.3, diameter: 2.4, fill: '#d8c08b', caps: '#cfb47b' },
    diode: { length: 5.2, diameter: 2.7, fill: '#242426' },
    inductor: { length: 6.6, diameter: 2.6, fill: '#7fae86', caps: '#77a47e' },
    fuse: { length: 6.4, diameter: 2.3, fill: '#d9e4ea' },
  };
  const spec = body[part.kind] ?? body['resistor']!;
  const half = Math.min(spec.length, length - 1.2) / 2;
  const radius = spec.diameter / 2;
  const inner: string[] = [];
  inner.push(
    lead({ x: -length / 2, y: 0 }, { x: -half + 0.2, y: 0 }),
    lead({ x: length / 2, y: 0 }, { x: half - 0.2, y: 0 }),
  );
  if (spec.caps === undefined) {
    inner.push(
      `<rect x="${fmt(-half)}" y="${fmt(-radius)}" width="${fmt(2 * half)}" height="${fmt(2 * radius)}" rx="${fmt(radius * 0.55)}" fill="${spec.fill}"/>`,
    );
  } else {
    // The carbon-film "dog bone": end caps wider than the lacquered film between them.
    const cap = half * 0.26;
    const neck = radius * 0.86;
    inner.push(
      `<path d="M${fmt(-half)} ${fmt(-radius + 0.25)}Q${fmt(-half)} ${fmt(-radius)} ${fmt(-half + 0.35)} ${fmt(-radius)}H${fmt(-half + cap)}Q${fmt(-half + cap + 0.45)} ${fmt(-neck)} ${fmt(-half + cap + 0.9)} ${fmt(-neck)}H${fmt(half - cap - 0.9)}Q${fmt(half - cap - 0.45)} ${fmt(-neck)} ${fmt(half - cap)} ${fmt(-radius)}H${fmt(half - 0.35)}Q${fmt(half)} ${fmt(-radius)} ${fmt(half)} ${fmt(-radius + 0.25)}V${fmt(radius - 0.25)}Q${fmt(half)} ${fmt(radius)} ${fmt(half - 0.35)} ${fmt(radius)}H${fmt(half - cap)}Q${fmt(half - cap - 0.45)} ${fmt(neck)} ${fmt(half - cap - 0.9)} ${fmt(neck)}H${fmt(-half + cap + 0.9)}Q${fmt(-half + cap + 0.45)} ${fmt(neck)} ${fmt(-half + cap)} ${fmt(radius)}H${fmt(-half + 0.35)}Q${fmt(-half)} ${fmt(radius)} ${fmt(-half)} ${fmt(radius - 0.25)}Z" fill="${spec.fill}"/>`,
    );
  }
  const bandAt = (start: number, width: number, color: string): string =>
    `<rect x="${fmt(start)}" y="${fmt(-radius)}" width="${fmt(width)}" height="${fmt(2 * radius)}" fill="${color}"/>`;
  switch (part.kind) {
    case 'resistor': {
      const bands = part.resistance === undefined ? undefined : resistorBandColors(part.resistance);
      const positions = [0.2, 0.33, 0.46, 0.74];
      for (const [index, color] of (bands ?? []).entries()) {
        inner.push(bandAt(-half + positions[index]! * 2 * half, 0.55, bandColor[color]));
      }
      break;
    }
    case 'diode': {
      // The cathode band, at the second leg's end (pin 2 is the cathode).
      inner.push(bandAt(half - 1.25, 0.6, '#c5c8cc'));
      break;
    }
    case 'fuse': {
      inner.push(
        bandAt(-half, 1.3, '#c3c7cc'),
        bandAt(half - 1.3, 1.3, '#c3c7cc'),
        `<path d="M${fmt(-half + 1.3)} 0Q${fmt(-half / 2)} -0.5 0 0T${fmt(half - 1.3)} 0" fill="none" stroke="#7a7f86" stroke-width="0.18"/>`,
      );
      break;
    }
    default: {
      break;
    }
  }
  // Cylinder shading over body and bands alike.
  inner.push(
    `<rect x="${fmt(-half)}" y="${fmt(-radius)}" width="${fmt(2 * half)}" height="${fmt(2 * radius)}" rx="${fmt(radius * 0.45)}" fill="url(#bb-cyl)"/>`,
  );
  const horizontal = Math.abs(Math.cos((angle * Math.PI) / 180)) > 0.7;
  return {
    svg: group(center, angle, inner.join('')),
    body: {
      center,
      halfWidth: horizontal ? half : radius,
      halfHeight: horizontal ? radius : half,
    },
  };
};

/**
 * A radial part's two legs, bent from their holes to the body bent over beside them, so both legs show in their holes.
 * The body is drawn over the legs' far ends.
 */
const radialLeads = ([a, b]: readonly [Point, Point], centre: Point, spread: number): string => {
  const length = distanceOf(a, b) || 1;
  const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  return (
    lead(a, { x: centre.x - along.x * spread, y: centre.y - along.y * spread }) +
    lead(b, { x: centre.x + along.x * spread, y: centre.y + along.y * spread })
  );
};

const radialCentre = (part: PlacedPart, [a, b]: readonly [Point, Point]): Point =>
  bodyCentre([a, b], [part.kind, part.capacitance, part.lean]);

/** A 5 mm LED seen from above: the dome, its flange flattened on the cathode side, the die frame through the epoxy. */
const drawLed = (part: PlacedPart, anode: Point, cathode: Point): Drawn => {
  const center = radialCentre(part, [anode, cathode]);
  const angle = angleOf(anode, cathode);
  const { epoxy, glow } = ledColor(part.color);
  const id = `bb-led-${part.componentId.replaceAll(/[^\w-]/gu, '')}`;
  const inner = [
    `<radialGradient id="${id}" cx="0.38" cy="0.35" r="0.72"><stop offset="0" stop-color="${glow}" stop-opacity="0.95"/><stop offset="0.45" stop-color="${epoxy}" stop-opacity="0.9"/><stop offset="1" stop-color="${epoxy}" stop-opacity="1"/></radialGradient>`,
    // Flange (5.8 mm) with the flat at the cathode.
    `<path d="M2.6 -1.29A2.9 2.9 0 1 0 2.6 1.29Z" fill="${epoxy}" stroke="#000" stroke-opacity="0.35" stroke-width="0.12"/>`,
    `<circle r="2.5" fill="url(#${id})"/>`,
    // The anvil (cathode, larger) and post seen through the epoxy.
    `<path d="M0.35 -0.9H1.45L1.2 0.9H0.35Z" fill="#000" fill-opacity="0.28"/>`,
    `<rect x="-1.2" y="-0.5" width="0.7" height="1" fill="#000" fill-opacity="0.22"/>`,
    `<ellipse cx="-0.85" cy="-0.95" rx="0.95" ry="0.55" transform="rotate(${fmt(-angle - 35)} -0.85 -0.95)" fill="#fff" fill-opacity="0.65"/>`,
    `<circle r="2.5" fill="none" stroke="#000" stroke-opacity="0.25" stroke-width="0.15"/>`,
  ];
  return {
    svg: radialLeads([anode, cathode], center, 1.27) + group(center, angle, inner.join('')),
    body: { center, halfWidth: 2.9, halfHeight: 2.9 },
  };
};

/** A ceramic disc capacitor leaning back: its face with the three-digit picofarad code. */
const drawCeramic = (part: PlacedPart, a: Point, b: Point): Drawn => {
  const center = radialCentre(part, [a, b]);
  const angle = angleOf(a, b);
  const code = capacitorCode(part.capacitance);
  const radius = 2.5;
  const inner = [
    `<ellipse cx="0" cy="0" rx="${radius}" ry="${radius * 0.92}" fill="#d98a2e"/>`,
    `<ellipse cx="0" cy="0" rx="${radius}" ry="${radius * 0.92}" fill="url(#bb-cyl)" opacity="0.6"/>`,
    `<ellipse cx="-0.7" cy="-1" rx="1.1" ry="0.55" fill="#fff" fill-opacity="0.35"/>`,
    code === undefined
      ? ''
      : `<text x="0" y="0.5" font-size="1.45" font-weight="700" text-anchor="middle" fill="#5a3208" font-family="Helvetica, Arial, sans-serif" transform="rotate(${fmt(-angle)})">${code}</text>`,
  ];
  return {
    svg: radialLeads([a, b], center, 1.1) + group(center, angle, inner.join('')),
    body: { center, halfWidth: 2.6, halfHeight: 2.6 },
  };
};

/** The three-digit EIA code of a capacitance: two digits and a power of ten, in picofarads. */
const capacitorCode = (farads: number | undefined): string | undefined => {
  if (farads === undefined || !(farads > 0)) {
    return undefined;
  }
  const picofarads = farads * 1e12;
  if (picofarads < 10) {
    return `${Math.round(picofarads * 10) / 10}`;
  }
  const exponent = Math.floor(Math.log10(picofarads)) - 1;
  return `${Math.round(picofarads / 10 ** exponent)}${exponent}`;
};

/** A radial electrolytic seen from above: the scored aluminium top inside the sleeve, the stripe at the − leg. */
const drawElectrolytic = (part: PlacedPart, positive: Point, negative: Point): Drawn => {
  const center = radialCentre(part, [positive, negative]);
  const angle = angleOf(positive, negative);
  const radius = electrolyticDiameter(part.capacitance) / 2;
  // The sleeve shows as a ring around the top; its stripe, on the negative side, carries dark minus marks.
  const [sleeve, spread] = [1.15, 1.05];
  const arc = (r: number, from: number, to: number): string =>
    `${fmt(r * Math.cos(from))} ${fmt(r * Math.sin(from))}A${fmt(r)} ${fmt(r)} 0 0 ${to > from ? 1 : 0} ${fmt(r * Math.cos(to))} ${fmt(r * Math.sin(to))}`;
  const minus = [-0.5, 0, 0.5].map((at) => {
    const r = radius - sleeve / 2;
    const [x, y] = [r * Math.cos(at), r * Math.sin(at)];
    // Each mark runs across the ring.
    const [dx, dy] = [Math.cos(at) * 0.3, Math.sin(at) * 0.3];
    return `M${fmt(x - dx)} ${fmt(y - dy)}L${fmt(x + dx)} ${fmt(y + dy)}`;
  });
  const inner = [
    `<circle r="${fmt(radius)}" fill="#1d2b55"/>`,
    `<path d="M${arc(radius, -spread, spread)}L${arc(radius - sleeve, spread, -spread)}Z" fill="#e9edf2" stroke="#9aa3ae" stroke-width="0.08"/>`,
    `<path d="${minus.join('')}" stroke="#1d2b55" stroke-width="0.26" stroke-linecap="round"/>`,
    `<circle r="${fmt(radius - sleeve)}" fill="url(#bb-alu)"/>`,
    `<path d="M${fmt(-(radius - 1.5))} 0H${fmt(radius - 1.5)}M0 ${fmt(-(radius - 1.5))}V${fmt(radius - 1.5)}" stroke="#6f767e" stroke-width="0.22" stroke-linecap="round"/>`,
    `<circle r="${fmt(radius)}" fill="none" stroke="#000" stroke-opacity="0.4" stroke-width="0.15"/>`,
  ];
  return {
    svg: radialLeads([positive, negative], center, 1.27) + group(center, angle, inner.join('')),
    body: { center, halfWidth: radius, halfHeight: radius },
  };
};

/** An HC-49/US crystal: the welded can, along its legs. */
const drawCrystal = (part: PlacedPart, a: Point, b: Point): Drawn => {
  const center = radialCentre(part, [a, b]);
  const angle = angleOf(a, b);
  const inner = [
    `<rect x="-5.25" y="-2.05" width="10.5" height="4.1" rx="2" fill="url(#bb-metal)"/>`,
    `<rect x="-4.75" y="-1.6" width="9.5" height="3.2" rx="1.6" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="0.18"/>`,
    part.value === undefined
      ? ''
      : `<text x="0" y="0.5" font-size="1.4" text-anchor="middle" fill="#3b4046" font-family="Helvetica, Arial, sans-serif" transform="rotate(${fmt(Math.abs(angle) > 90 ? 180 : 0)})">${escapeXml(part.value)}</text>`,
  ];
  const horizontal = Math.abs(Math.cos((angle * Math.PI) / 180)) > 0.7;
  return {
    svg: radialLeads([a, b], center, 2.44) + group(center, angle, inner.join('')),
    body: {
      center,
      halfWidth: horizontal ? 5.3 : 2.1,
      halfHeight: horizontal ? 2.1 : 5.3,
    },
  };
};

/** A body with no likeness of its own: a grey moulded block with its designator. */
const drawGeneric = (part: PlacedPart, a: Point, b: Point): Drawn => {
  const center = midpoint(a, b);
  const angle = angleOf(a, b);
  const length = distanceOf(a, b);
  const half = Math.min(3.2, length / 2 - 0.6);
  const inner = [
    lead({ x: -length / 2, y: 0 }, { x: -half, y: 0 }),
    lead({ x: length / 2, y: 0 }, { x: half, y: 0 }),
    `<rect x="${fmt(-half)}" y="-1.6" width="${fmt(2 * half)}" height="3.2" rx="0.5" fill="#5d6168"/>`,
    `<rect x="${fmt(-half)}" y="-1.6" width="${fmt(2 * half)}" height="3.2" rx="0.5" fill="url(#bb-cyl)" opacity="0.5"/>`,
    `<text x="0" y="0.45" font-size="1.2" text-anchor="middle" fill="#e6e7e9" font-family="Helvetica, Arial, sans-serif" transform="rotate(${fmt(Math.abs(angle) > 90 ? 180 : 0)})">${escapeXml(part.name)}</text>`,
  ];
  const horizontal = Math.abs(Math.cos((angle * Math.PI) / 180)) > 0.7;
  return {
    svg: group(center, angle, inner.join('')),
    body: { center, halfWidth: horizontal ? half : 1.6, halfHeight: horizontal ? 1.6 : half },
  };
};

/** A 3362 trimmer potentiometer's 6.6 mm square body, centred on its local origin: the blue case and the white rotor. */
const trimmer = (value: string | undefined): string =>
  `<rect x="-3.3" y="-3.3" width="6.6" height="6.6" rx="0.5" fill="#2d5fb8"/>` +
  `<rect x="-3.3" y="-3.3" width="6.6" height="6.6" rx="0.5" fill="url(#bb-cyl)" opacity="0.35"/>` +
  `<circle r="2.25" fill="#f3f1ea" stroke="#b8b5aa" stroke-width="0.2"/>` +
  `<path d="M-1.5 0H1.5M0 -1.5V1.5" stroke="#8d8a80" stroke-width="0.55" stroke-linecap="round"/>` +
  (value === undefined
    ? ''
    : `<text x="0" y="-2.55" font-size="0.75" text-anchor="middle" fill="#eef3fb" font-family="Helvetica, Arial, sans-serif">${escapeXml(value.slice(0, 8))}</text>`);

/** A two-legged trimmer: its outer legs in the board and the body bent over beside them, so both legs show. */
const drawTrimmer = (part: PlacedPart, a: Point, b: Point): Drawn => {
  const center = radialCentre(part, [a, b]);
  return {
    svg: radialLeads([a, b], center, distanceOf(a, b) / 2) + group(center, angleOf(a, b), trimmer(part.value)),
    body: { center, halfWidth: 3.3, halfHeight: 3.3 },
  };
};

/**
 * A three-legged part over three holes in a row, its body standing beside the row (away from the channel) so all three
 * legs show: a TO-92 transistor with its flat face toward the legs, a 3362 trimmer, or a plain block with its
 * designator for any other three-pin part.
 */
const drawThreeLeg = (part: PlacedPart, points: readonly Point[]): Drawn => {
  const first = points[0]!;
  const last = points.at(-1)!;
  const middle = midpoint(first, last);
  const angle = angleOf(first, last);
  const side = threeLegSide(part);
  const radians = (-angle * Math.PI) / 180;
  const inner: string[] = [];
  // Body extents across the legs, from the legs' row: its near edge, and its far edge.
  const near = 0.95;
  const far = part.kind === 'potentiometer' ? near + 6.6 : part.kind === 'transistor' ? near + 2.3 : near + 3;
  for (const point of points) {
    const x = (point.x - middle.x) * Math.cos(radians) - (point.y - middle.y) * Math.sin(radians);
    inner.push(
      lead({ x, y: 0 }, { x: x * (part.kind === 'potentiometer' ? 0.9 : 0.5), y: side * (near + 0.35) }, 0.45),
    );
  }
  const label = escapeXml((part.kind === 'three-terminal' ? part.name : (part.value ?? '')).slice(0, 8));
  const across = side * ((near + far) / 2);
  if (part.kind === 'potentiometer') {
    inner.push(`<g transform="translate(0 ${fmt(across)})">${trimmer(part.value)}</g>`);
  } else if (part.kind === 'transistor') {
    // The flat face toward the legs; the moulded half-round beyond it.
    const flat = side * near;
    inner.push(
      `<path d="M-2.3 ${fmt(flat)}H2.3A2.3 2.3 0 0 ${side > 0 ? 1 : 0} -2.3 ${fmt(flat)}Z" fill="url(#bb-epoxy)"/>`,
      `<path d="M-2.3 ${fmt(flat)}H2.3" stroke="#4a4b50" stroke-width="0.25"/>`,
      `<text x="0" y="${fmt(side * (near + 1) + 0.3)}" font-size="0.8" text-anchor="middle" fill="#c9cacc" font-family="Helvetica, Arial, sans-serif">${label}</text>`,
    );
  } else {
    const [top, bottom] = side > 0 ? [near, far] : [-far, -near];
    inner.push(
      `<rect x="-3.4" y="${fmt(top)}" width="6.8" height="${fmt(bottom - top)}" rx="0.45" fill="#3b3f46"/>`,
      `<rect x="-3.4" y="${fmt(top)}" width="6.8" height="${fmt(bottom - top)}" rx="0.45" fill="url(#bb-cyl)" opacity="0.4"/>`,
      `<text x="0" y="${fmt(across + 0.4)}" font-size="1.1" text-anchor="middle" fill="#e6e7e9" font-family="Helvetica, Arial, sans-serif">${label}</text>`,
    );
  }
  const halfAcross = (far - near) / 2;
  const halfAlong = part.kind === 'potentiometer' ? 3.3 : Math.max(2.4, distanceOf(first, last) / 2);
  const center = {
    x: middle.x - Math.sin((angle * Math.PI) / 180) * across,
    y: middle.y + Math.cos((angle * Math.PI) / 180) * across,
  };
  const horizontal = Math.abs(Math.cos((angle * Math.PI) / 180)) > 0.7;
  return {
    svg: group(middle, angle, inner.join('')),
    body: {
      center,
      halfWidth: horizontal ? halfAlong : halfAcross,
      halfHeight: horizontal ? halfAcross : halfAlong,
    },
  };
};

/** A 6 × 6 mm tactile switch straddling the channel: steel cover, black base corners and the round actuator. */
const drawButton = (_part: PlacedPart, points: readonly Point[]): Drawn => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const center = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  const inner: string[] = [];
  for (const point of points) {
    const local = { x: point.x - center.x, y: point.y - center.y };
    inner.push(lead(local, { x: local.x * 0.75, y: Math.sign(local.y) * 2.6 }, 0.6));
  }
  inner.push(
    `<rect x="-3" y="-3" width="6" height="6" rx="0.4" fill="#1f1f21"/>`,
    `<rect x="-2.75" y="-2.75" width="5.5" height="5.5" rx="0.3" fill="url(#bb-metal-flat)"/>`,
    `<circle r="1.95" fill="#16171a"/>`,
    `<circle r="1.75" fill="url(#bb-knob)"/>`,
    `<circle cx="-0.55" cy="-0.6" r="0.55" fill="#fff" fill-opacity="0.18"/>`,
  );
  return {
    svg: group(center, 0, inner.join('')),
    body: { center, halfWidth: 3, halfHeight: 3 },
  };
};

/** A male pin header in a row: black plastic per pin with a gold square post. */
const drawHeader = (_part: PlacedPart, points: readonly Point[]): Drawn => {
  const xs = points.map((point) => point.x);
  const center = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: points[0]!.y,
  };
  const inner: string[] = [];
  for (const point of points) {
    const x = point.x - center.x;
    inner.push(
      `<path d="M${fmt(x - 1.27)} -0.95L${fmt(x - 0.95)} -1.27H${fmt(x + 0.95)}L${fmt(x + 1.27)} -0.95V0.95L${fmt(x + 0.95)} 1.27H${fmt(x - 0.95)}L${fmt(x - 1.27)} 0.95Z" fill="url(#bb-epoxy)" stroke="#000" stroke-width="0.08"/>`,
      `<rect x="${fmt(x - 0.32)}" y="-0.32" width="0.64" height="0.64" fill="url(#bb-gold)"/>`,
    );
  }
  // Pin 1: a white triangle moulded into its corner.
  const pin1 = points[0]!.x - center.x;
  inner.push(`<path d="M${fmt(pin1 - 1.05)} -1.05H${fmt(pin1 - 0.35)}L${fmt(pin1 - 1.05)} -0.35Z" fill="#f4f4f2"/>`);
  return {
    svg: group(center, 0, inner.join('')),
    body: {
      center,
      halfWidth: (Math.max(...xs) - Math.min(...xs)) / 2 + 1.3,
      halfHeight: 1.3,
    },
  };
};

/** A DIP straddling the channel, or a chip on its breakout board with the same two rows of pins. */
const drawChip = (part: PlacedPart, layout: BreadboardLayout): Drawn => {
  const positions = part.legs.map((leg) => ({
    leg,
    point: holeAt(layout, leg.hole),
  }));
  const xs = positions.map(({ point }) => point.x);
  const topRow = Math.min(...positions.map(({ point }) => point.y));
  const bottomRow = Math.max(...positions.map(({ point }) => point.y));
  const halfCount = (part.pinCount ?? part.legs.length) / 2;
  const left = Math.min(...xs);
  const right = left + (halfCount - 1) * pitch;
  const center = { x: (left + right) / 2, y: (topRow + bottomRow) / 2 };
  const length = halfCount * pitch - 0.8;
  const inner: string[] = [];
  if (part.kind === 'breakout') {
    const boardHalfHeight = (bottomRow - topRow) / 2 + breakoutMargin;
    const boardHalfLength = length / 2 + 1.4;
    inner.push(
      `<rect x="${fmt(-boardHalfLength)}" y="${fmt(-boardHalfHeight)}" width="${fmt(2 * boardHalfLength)}" height="${fmt(2 * boardHalfHeight)}" rx="0.8" fill="#3b2a78"/>`,
      `<rect x="${fmt(-boardHalfLength + 0.3)}" y="${fmt(-boardHalfHeight + 0.3)}" width="${fmt(2 * boardHalfLength - 0.6)}" height="${fmt(2 * boardHalfHeight - 0.6)}" rx="0.6" fill="none" stroke="#fff" stroke-opacity="0.12" stroke-width="0.2"/>`,
    );
    // Each pin's full name, turned to read up the board's margin beside the pin and sized to fit it.
    const room = breakoutMargin - 1.4;
    for (const { leg, point } of positions) {
      const x = point.x - center.x;
      const y = point.y - center.y;
      const name = leg.label.replace(/^pin(?=\d)/u, '');
      const size = Math.min(0.72, room / Math.max(1, textWidth(name, 1)));
      const anchor = { x: x + size * 0.36, y: y < 0 ? y - 1.15 : y + 1.15 };
      inner.push(
        `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="0.95" fill="url(#bb-gold)"/>`,
        `<rect x="${fmt(x - 0.32)}" y="${fmt(y - 0.32)}" width="0.64" height="0.64" fill="#3a2e14" fill-opacity="0.6"/>`,
        `<text x="${fmt(anchor.x)}" y="${fmt(anchor.y)}" font-size="${fmt(size)}" text-anchor="${y < 0 ? 'start' : 'end'}" transform="rotate(-90 ${fmt(anchor.x)} ${fmt(anchor.y)})" fill="#f4f1ff" font-family="Helvetica, Arial, sans-serif">${escapeXml(name)}</text>`,
      );
    }
    const chipSize = Math.min(length * 0.6, bottomRow - topRow - 3);
    inner.push(
      `<rect x="${fmt(-chipSize / 2 - 0.35)}" y="${fmt(-chipSize / 2 - 0.35)}" width="${fmt(chipSize + 0.7)}" height="${fmt(chipSize + 0.7)}" fill="#a9adb3"/>`,
      `<rect x="${fmt(-chipSize / 2)}" y="${fmt(-chipSize / 2)}" width="${fmt(chipSize)}" height="${fmt(chipSize)}" fill="url(#bb-epoxy)"/>`,
      `<circle cx="${fmt(-chipSize / 2 + 0.6)}" cy="${fmt(chipSize / 2 - 0.6)}" r="0.3" fill="#000"/>`,
      `<text x="0" y="0.3" font-size="${fmt(Math.min(0.8, (chipSize - 0.6) / (0.6 * Math.max(1, (part.value ?? part.name).slice(0, 12).length))))}" text-anchor="middle" fill="#cfd0d2" font-family="Helvetica, Arial, sans-serif">${escapeXml((part.value ?? part.name).slice(0, 12))}</text>`,
    );
    return {
      svg: group(center, 0, inner.join('')),
      body: { center, halfWidth: boardHalfLength, halfHeight: boardHalfHeight },
    };
  }
  const halfWidth = 6.35 / 2;
  // Pins: a wide shoulder at the body and the narrow leg down into the hole.
  for (const { point } of positions) {
    const x = point.x - center.x;
    const y = point.y - center.y;
    const towards = Math.sign(y);
    inner.push(
      `<rect x="${fmt(x - 0.75)}" y="${fmt(towards > 0 ? halfWidth - 0.1 : -halfWidth - 0.55)}" width="1.5" height="0.65" fill="url(#bb-metal-flat)"/>`,
      `<rect x="${fmt(x - 0.26)}" y="${fmt(towards > 0 ? halfWidth + 0.5 : y)}" width="0.52" height="${fmt(Math.abs(y) - halfWidth - 0.5)}" fill="url(#bb-metal-flat)"/>`,
      `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="0.3" fill="#55595e"/>`,
    );
  }
  inner.push(
    `<rect x="${fmt(-length / 2)}" y="${fmt(-halfWidth)}" width="${fmt(length)}" height="${fmt(2 * halfWidth)}" rx="0.35" fill="url(#bb-epoxy)"/>`,
    `<rect x="${fmt(-length / 2 + 0.35)}" y="${fmt(-halfWidth + 0.35)}" width="${fmt(length - 0.7)}" height="${fmt(2 * halfWidth - 0.7)}" rx="0.2" fill="none" stroke="#fff" stroke-opacity="0.07" stroke-width="0.3"/>`,
    // The notch at the pin-1 end and the pin-1 dimple at the bottom left.
    `<path d="M${fmt(-length / 2)} -0.85A0.85 0.85 0 0 1 ${fmt(-length / 2)} 0.85Z" fill="#0b0b0c"/>`,
    `<circle cx="${fmt(-length / 2 + 1.05)}" cy="${fmt(halfWidth - 1.05)}" r="0.45" fill="#101012" stroke="#3a3b3f" stroke-width="0.08"/>`,
    `<text x="0" y="0.45" font-size="${fmt(Math.min(1.35, (length - 1.6) / Math.max(1, textWidth(part.value ?? part.name, 1))))}" text-anchor="middle" fill="#cfd0d2" font-family="Helvetica, Arial, sans-serif">${escapeXml(part.value ?? part.name)}</text>`,
  );
  return {
    svg: group(center, 0, inner.join('')),
    body: { center, halfWidth: length / 2, halfHeight: halfWidth },
  };
};

const drawPart = (part: PlacedPart, layout: BreadboardLayout): Drawn => {
  const points = part.legs.map((leg) => holeAt(layout, leg.hole));
  const [a, b] = [points[0]!, points[1] ?? points[0]!];
  switch (part.kind) {
    case 'resistor':
    case 'diode':
    case 'inductor':
    case 'fuse': {
      return drawAxial(part, a, b);
    }
    case 'led': {
      return drawLed(part, a, b);
    }
    case 'capacitor': {
      return drawCeramic(part, a, b);
    }
    case 'electrolytic': {
      return drawElectrolytic(part, a, b);
    }
    case 'crystal': {
      return drawCrystal(part, a, b);
    }
    case 'potentiometer': {
      return points.length === 2 ? drawTrimmer(part, a, b) : drawThreeLeg(part, points);
    }
    case 'transistor':
    case 'three-terminal': {
      return drawThreeLeg(part, points);
    }
    case 'push-button': {
      return drawButton(part, points);
    }
    case 'header': {
      return drawHeader(part, points);
    }
    case 'dip':
    case 'breakout': {
      return drawChip(part, layout);
    }
    case 'two-terminal': {
      return drawGeneric(part, a, b);
    }
  }
};

/**
 * Points along a routed wire: its corner points with each corner rounded, as a flexible jumper bends, by up to
 * `radius` millimetres (less where a run is short).
 */
const wirePath = (corners: readonly Point[], radius = 1.6): Point[] => {
  if (corners.length < 3) {
    return [...corners];
  }
  const points: Point[] = [corners[0]!];
  for (let index = 1; index < corners.length - 1; index++) {
    const [before, corner, after] = [corners[index - 1]!, corners[index]!, corners[index + 1]!];
    const inLength = distanceOf(before, corner);
    const outLength = distanceOf(corner, after);
    const cut = Math.min(radius, inLength / 2, outLength / 2);
    const start = {
      x: corner.x + ((before.x - corner.x) / inLength) * cut,
      y: corner.y + ((before.y - corner.y) / inLength) * cut,
    };
    const end = {
      x: corner.x + ((after.x - corner.x) / outLength) * cut,
      y: corner.y + ((after.y - corner.y) / outLength) * cut,
    };
    for (let step = 0; step <= 6; step++) {
      const t = step / 6;
      points.push({
        x: (1 - t) ** 2 * start.x + 2 * (1 - t) * t * corner.x + t ** 2 * end.x,
        y: (1 - t) ** 2 * start.y + 2 * (1 - t) * t * corner.y + t ** 2 * end.y,
      });
    }
  }
  points.push(corners.at(-1)!);
  return points;
};

/** The polyline without `trim` millimetres at each end: the insulation stops short of the stripped ends. */
const trimmed = (points: readonly Point[], trim: number): Point[] => {
  const cut = (line: readonly Point[]): Point[] => {
    let remaining = trim;
    for (let index = 1; index < line.length; index++) {
      const segment = distanceOf(line[index - 1]!, line[index]!);
      if (segment >= remaining) {
        const t = remaining / segment;
        const start = {
          x: line[index - 1]!.x + (line[index]!.x - line[index - 1]!.x) * t,
          y: line[index - 1]!.y + (line[index]!.y - line[index - 1]!.y) * t,
        };
        return [start, ...line.slice(index)];
      }
      remaining -= segment;
    }
    return [...line];
  };
  return cut(cut(points).toReversed()).toReversed();
};

const polyline = (points: readonly Point[]): string =>
  points.map((point, index) => `${index === 0 ? 'M' : 'L'}${fmt(point.x)} ${fmt(point.y)}`).join('');

/**
 * A 22 AWG jumper: stripped tinned ends in the holes, insulation with its edge and a highlight. A short jumper is
 * stripped shorter, so its insulation still reads as a wire.
 */
const drawWire = (corners: readonly Point[], color: WireColor, title = ''): string => {
  const points = wirePath(corners);
  const [from, to] = [corners[0]!, corners.at(-1)!];
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    length += distanceOf(points[index - 1]!, points[index]!);
  }
  const insulation = polyline(trimmed(points, Math.min(1.1, length * 0.2)));
  const { base, edge } = wireColor[color];
  return (
    `<g class="bb-wire" data-color="${color}">` +
    (title === '' ? '' : `<title>${escapeXml(title)}</title>`) +
    `<path d="${insulation}" fill="none" stroke="#000" stroke-opacity="0.2" stroke-width="${insulationWidth[0] + 0.2}" stroke-linecap="round" stroke-linejoin="round" transform="translate(0.35 0.6)"/>` +
    `<circle cx="${fmt(from.x)}" cy="${fmt(from.y)}" r="0.32" fill="#55595e"/><circle cx="${fmt(to.x)}" cy="${fmt(to.y)}" r="0.32" fill="#55595e"/>` +
    `<path d="${polyline(points)}" fill="none" stroke="#a7acb2" stroke-width="0.6" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${insulation}" fill="none" stroke="${edge}" stroke-width="${insulationWidth[0]}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${insulation}" fill="none" stroke="${base}" stroke-width="${insulationWidth[1]}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${insulation}" fill="none" stroke="#fff" stroke-opacity="0.38" stroke-width="0.32" stroke-linecap="round" stroke-linejoin="round" transform="translate(-0.18 -0.22)"/>` +
    '</g>'
  );
};

/** The supply beside the first board: a battery (9 V block, or two AA cells up to 3.3 V) or a bench supply. */
const drawSupply = (supply: Supply, layout: BreadboardLayout, index: number): string => {
  const plus = holeAt(layout, supply.positive.hole);
  const minus = holeAt(layout, supply.negative.hole);
  const top = index === 0 ? 0 : layout.spec.height + 4;
  const out: string[] = [];
  const voltage = supply.voltage === undefined ? '' : `${Math.round(supply.voltage * 100) / 100}V`;
  let terminals: { plus: Point; minus: Point };
  if (supply.style === 'battery' && supply.voltage !== undefined && supply.voltage <= 3.3) {
    // Two AA cells (14.5 × 50.5 mm) side by side in a holder, the leads leaving its top.
    const cell = (x: number, flip: boolean): string =>
      `<rect x="${fmt(x)}" y="${fmt(top + 2.2)}" width="14.5" height="50.5" rx="1.6" fill="#2f3237"/>` +
      `<rect x="${fmt(x)}" y="${fmt(top + (flip ? 2.2 : 41.7))}" width="14.5" height="11" fill="#c9cdd2"/>` +
      `<rect x="${fmt(x)}" y="${fmt(top + 2.2)}" width="14.5" height="50.5" rx="1.6" fill="url(#bb-cyl-v)"/>` +
      `<text x="${fmt(x + 7.25)}" y="${fmt(top + 28)}" font-size="2.6" font-weight="700" text-anchor="middle" fill="#e8eaed" font-family="Helvetica, Arial, sans-serif" transform="rotate(-90 ${fmt(x + 7.25)} ${fmt(top + 28)})">AA 1.5V</text>`;
    out.push(
      `<rect x="-39" y="${fmt(top)}" width="33" height="55" rx="1.4" fill="url(#bb-epoxy)"/>`,
      cell(-37.6, false),
      cell(-22, true),
    );
    terminals = { plus: { x: -12, y: top + 1 }, minus: { x: -33, y: top + 1 } };
  } else if (supply.style === 'battery') {
    // A 9 V block (26.5 × 48.5 mm) standing beside the board, its snap and leads at the top.
    const x = -36;
    out.push(
      `<rect x="${x}" y="${fmt(top + 3)}" width="26.5" height="45.5" rx="1.8" fill="#26282d"/>`,
      `<rect x="${x}" y="${fmt(top + 16)}" width="26.5" height="20" fill="#c9ccd1"/>`,
      `<rect x="${x}" y="${fmt(top + 3)}" width="26.5" height="45.5" rx="1.8" fill="url(#bb-cyl-v)"/>`,
      voltage
        ? `<text x="${fmt(x + 13.25)}" y="${fmt(top + 27.6)}" font-size="6" font-weight="800" text-anchor="middle" fill="#26282d" font-family="Helvetica, Arial, sans-serif">${voltage}</text>` +
            `<text x="${fmt(x + 13.25)}" y="${fmt(top + 33.6)}" font-size="2.4" font-weight="700" text-anchor="middle" fill="#3b3e44" font-family="Helvetica, Arial, sans-serif">${escapeXml(supply.name)}</text>`
        : `<text x="${fmt(x + 13.25)}" y="${fmt(top + 28.3)}" font-size="3.4" font-weight="800" text-anchor="middle" fill="#26282d" font-family="Helvetica, Arial, sans-serif">${escapeXml(supply.name)}</text>`,
      `<rect x="${fmt(x + 2)}" y="${fmt(top)}" width="22.5" height="6.5" rx="1.4" fill="#141416"/>`,
      `<rect x="${fmt(x + 2)}" y="${fmt(top)}" width="22.5" height="6.5" rx="1.4" fill="url(#bb-cyl)" opacity="0.35"/>`,
    );
    // + on the right, nearer the board, so its lead to the outer rail nests over the − lead to the inner one.
    terminals = {
      plus: { x: x + 19, y: top + 0.6 },
      minus: { x: x + 7.5, y: top + 0.6 },
    };
  } else {
    // A bench supply's output: the display and two binding posts.
    out.push(
      `<rect x="-42" y="${fmt(top)}" width="34" height="26" rx="1.6" fill="#3a3d43"/>`,
      `<rect x="-39.5" y="${fmt(top + 2.5)}" width="22" height="9" rx="0.6" fill="#0d1a12"/>`,
      `<text x="-28.5" y="${fmt(top + 9.3)}" font-size="5" font-weight="700" text-anchor="middle" fill="#46f08a" font-family="Menlo, Consolas, monospace">${voltage || '--.-V'}</text>`,
      `<circle cx="-14" cy="${fmt(top + 8)}" r="2.4" fill="#c4262b"/><circle cx="-14" cy="${fmt(top + 18)}" r="2.4" fill="#1b1b1d"/>`,
      `<text x="-14" y="${fmt(top + 13.6)}" font-size="1.6" text-anchor="middle" fill="#d9dbe0" font-family="Helvetica, Arial, sans-serif">+  −</text>`,
    );
    terminals = {
      plus: { x: -14, y: top + 8 },
      minus: { x: -14, y: top + 18 },
    };
  }
  // Each lead runs level into its rail hole from the left, bending once on its way from the terminal.
  const leadPath = (from: Point, to: Point): Point[] => [
    from,
    { x: Math.min(to.x - 4, (from.x + to.x) / 2), y: to.y },
    to,
  ];
  out.push(
    drawWire(leadPath(terminals.plus, plus), 'red', `${supply.name} + → ${holeName(layout, supply.positive.hole)}`),
    drawWire(leadPath(terminals.minus, minus), 'black', `${supply.name} − → ${holeName(layout, supply.negative.hole)}`),
  );
  const title = `${supply.name}${voltage ? ` ${voltage}` : ''} ${supply.style === 'battery' ? 'battery' : 'supply'}`;
  return `<g class="bb-supply" data-component="${escapeXml(supply.name)}"><title>${escapeXml(title)}</title>${out.join('')}</g>`;
};

type Box = { x: number; y: number; width: number; height: number };

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The nearest point of a box to a point. */
const nearestOn = (box: Box, point: Point): Point => ({
  x: Math.min(box.x + box.width, Math.max(box.x, point.x)),
  y: Math.min(box.y + box.height, Math.max(box.y, point.y)),
});

/** Whether two segments cross (or touch). */
const segmentsCross = ([a, b]: readonly [Point, Point], [c, d]: readonly [Point, Point]): boolean => {
  const side = (p: Point, q: Point, r: Point): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const [d1, d2, d3, d4] = [side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d)];
  return d1 * d2 <= 0 && d3 * d4 <= 0;
};

/** The longest value a label prints in full; a longer one is cut with an ellipsis. */
const labelValueLength = 14;

/** What a label must keep off, and how much each costs where the label covers it. */
type LabelObstacles = {
  readonly bodies: readonly Box[];
  /** Legs and polarity marks. */
  readonly legs: readonly Point[];
  /** Wire ends and bends. */
  readonly ends: readonly Point[];
  /** Points every 0.8 mm along every wire. */
  readonly runs: readonly Point[];
  readonly wires: ReadonlyArray<readonly [Point, Point]>;
  /** The printed column numbers and row letters. */
  readonly legend: readonly Point[];
};

const labelObstacles = (
  layout: BreadboardLayout,
  drawn: ReadonlyArray<{ part: PlacedPart; body: Footprint }>,
  marks: readonly Point[],
): LabelObstacles => ({
  bodies: drawn.map(({ body }) => ({
    x: body.center.x - body.halfWidth,
    y: body.center.y - body.halfHeight,
    width: 2 * body.halfWidth,
    height: 2 * body.halfHeight,
  })),
  ends: layout.wires.flatMap((wire) => wire.path),
  legs: [...layout.parts.flatMap((part) => part.legs.map((leg) => holeAt(layout, leg.hole))), ...marks],
  runs: layout.wires.flatMap((wire) =>
    wire.path.slice(1).flatMap((point, at) => {
      const start = wire.path[at]!;
      const count = Math.max(1, Math.round(distanceOf(start, point) / 0.8));
      return Array.from({ length: count }, (_, step) => ({
        x: start.x + ((point.x - start.x) * step) / count,
        y: start.y + ((point.y - start.y) * step) / count,
      }));
    }),
  ),
  wires: layout.wires.flatMap((wire) =>
    wire.path.slice(1).map((point, at): readonly [Point, Point] => [wire.path[at]!, point]),
  ),
  legend: Array.from({ length: layout.boards }, (_, board) => legendPoints(layout, board)).flat(),
});

/**
 * Part labels placed beside their bodies at the clearest of a ring of spots: never over another label, then over the
 * fewest bodies, legs, wire ends and bends, wire runs and printed legend, with no wire between the label and its part,
 * a nearer spot winning a tie. A label set off from its part points to it with a thin leader.
 */
const drawLabels = (
  layout: BreadboardLayout,
  drawn: ReadonlyArray<{ part: PlacedPart; body: Footprint }>,
  marks: readonly Point[],
): string => {
  const { bodies, legs, ends, runs, wires, legend } = labelObstacles(layout, drawn, marks);
  const placed: Box[] = [];
  const out: string[] = [];
  for (const [index, { part, body }] of drawn.entries()) {
    const raw = part.value === undefined || part.value === part.name ? undefined : part.value;
    const value = raw !== undefined && raw.length > labelValueLength ? `${raw.slice(0, labelValueLength - 1)}…` : raw;
    const fontSize = 1.35;
    const width = (textWidth(part.name, 1.08) + (value === undefined ? 0 : 0.6 + textWidth(value))) * fontSize + 1.4;
    const height = fontSize + 0.8;
    const own = bodies[index]!;
    const [left, right, top, bottom] = [own.x, own.x + own.width, own.y, own.y + own.height];
    const middle = { x: body.center.x - width / 2, y: body.center.y - height / 2 };
    const candidates: Point[] = [
      { x: middle.x, y: top - height - 0.7 },
      { x: middle.x, y: bottom + 0.7 },
      { x: right + 0.8, y: middle.y },
      { x: left - width - 0.8, y: middle.y },
      { x: right + 0.6, y: top - height - 0.6 },
      { x: left - width - 0.6, y: top - height - 0.6 },
      { x: right + 0.6, y: bottom + 0.6 },
      { x: left - width - 0.6, y: bottom + 0.6 },
      { x: middle.x, y: top - 2 * height - 1.2 },
      { x: middle.x, y: bottom + height + 1.2 },
      { x: right + width / 2 + 1.6, y: middle.y },
      { x: left - 1.5 * width - 1.6, y: middle.y },
    ];
    const inside = (candidate: Box, point: Point): boolean =>
      point.x > candidate.x - 0.3 &&
      point.x < candidate.x + candidate.width + 0.3 &&
      point.y > candidate.y - 0.3 &&
      point.y < candidate.y + candidate.height + 0.3;
    // A wire between the label and its part reads as the label belonging to whatever lies beyond the wire.
    const between = (candidate: Box): number => {
      const centre = { x: candidate.x + candidate.width / 2, y: candidate.y + candidate.height / 2 };
      const link = [nearestOn(candidate, nearestOn(own, centre)), nearestOn(own, centre)] as const;
      return wires.filter((segment) => segmentsCross(link, segment)).length;
    };
    const score = (candidate: Box, order: number): number =>
      (placed.some((other) => overlaps(candidate, other)) ? 1000 : 0) +
      (candidate.x < 0.5 ||
      candidate.x + candidate.width > layout.spec.width - 0.5 ||
      candidate.y < 0.5 ||
      candidate.y + candidate.height > layout.boards * (layout.spec.height + boardGap) - boardGap - 0.5
        ? 500
        : 0) +
      bodies.filter((other, bodyIndex) => bodyIndex !== index && overlaps(candidate, other)).length * 40 +
      legs.filter((point) => inside(candidate, point)).length * 30 +
      ends.filter((point) => inside(candidate, point)).length * 12 +
      runs.filter((point) => inside(candidate, point)).length * 2 +
      legend.filter((point) => inside(candidate, point)).length * 3 +
      between(candidate) * 30 +
      order * 2;
    let box: Box = { ...candidates[0]!, width, height };
    let bestScore = Number.POSITIVE_INFINITY;
    for (const [order, point] of candidates.entries()) {
      const candidate = { ...point, width, height };
      const candidateScore = score(candidate, order);
      if (candidateScore < bestScore) {
        [box, bestScore] = [candidate, candidateScore];
      }
    }
    placed.push(box);
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const [from, to] = [nearestOn(box, nearestOn(own, centre)), nearestOn(own, centre)];
    const leader =
      distanceOf(from, to) > 1
        ? `<line x1="${fmt(from.x)}" y1="${fmt(from.y)}" x2="${fmt(to.x)}" y2="${fmt(to.y)}" stroke="#1f2328" stroke-opacity="0.55" stroke-width="0.15" stroke-linecap="round"/>`
        : '';
    out.push(
      `<g class="bb-label" data-component="${escapeXml(part.name)}">${leader}` +
        `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.width)}" height="${fmt(box.height)}" rx="${fmt(box.height / 2)}" fill="#ffffff" fill-opacity="0.94" stroke="#1f2328" stroke-opacity="0.22" stroke-width="0.15"/>` +
        `<text x="${fmt(centre.x)}" y="${fmt(centre.y + fontSize * 0.36)}" font-size="${fontSize}" text-anchor="middle" fill="#1f2328" font-family="Helvetica, Arial, sans-serif"><tspan font-weight="700">${escapeXml(part.name)}</tspan>${value === undefined ? '' : `<tspan dx="0.8" fill="#4b5058">${escapeXml(value)}</tspan>`}</text></g>`,
    );
  }
  return out.join('');
};

/** Rail net names at the right end of each board's used rails. */
const drawRailLabels = (layout: BreadboardLayout): string =>
  layout.rails
    .map(({ board, rail, label }) => {
      const { y } = holePosition(layout.spec, {
        board,
        kind: 'rail',
        rail,
        column: 1,
      });
      const x = boardOrigin(layout.spec, board).x + layout.spec.width + 1.2;
      const color = railPolarity[rail] === '+' ? '#c0282b' : '#24529e';
      return `<text class="bb-rail-label" x="${fmt(x)}" y="${fmt(y + 0.6)}" font-size="1.7" font-weight="700" fill="${color}" font-family="Helvetica, Arial, sans-serif">${escapeXml(label)}</text>`;
    })
    .join('');

/** A part's title for assistive technology and hover: designator, value, and each pin's hole. */
const partTitle = (layout: BreadboardLayout, part: PlacedPart): string =>
  `${part.name}${part.value === undefined || part.value === part.name ? '' : ` ${part.value}`}: ${part.legs
    .map((leg) => `${leg.label.replace(/^pin(?=\d)/u, 'pin ')} → ${holeName(layout, leg.hole)}`)
    .join(', ')}`;

/** A view's result: the SVG and the problems the layout met. */
export type BreadboardView = {
  svg: string;
  /** Parts not on the board, with why. */
  skipped: BreadboardLayout['skipped'];
  /** Whether the board wires exactly the circuit's nets over the placed parts. */
  connected: boolean;
};

/**
 * Draws a circuit on breadboards.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param options - The view's options.
 * @returns The SVG, the skipped parts and whether the wiring matches the netlist.
 */
export const renderBreadboardView = (
  circuitJson: ReadonlyArray<{ type: string }>,
  options: BreadboardViewOptions = {},
): BreadboardView => {
  const layout = layoutBreadboard(circuitJson);
  const { spec } = layout;
  const margin = {
    left: layout.supplies.length > 0 ? 46 : 6,
    right: 14,
    top: 6,
    bottom: 6,
  };
  const contentWidth = spec.width;
  const contentHeight = layout.boards * spec.height + (layout.boards - 1) * boardGap;
  const width = (margin.left + contentWidth + margin.right) * scale;
  const height = (margin.top + contentHeight + margin.bottom) * scale;
  const drawn = layout.parts.map((part) => ({
    part,
    ...drawPart(part, layout),
  }));
  // Parts with more legs stand lower, so two-legged parts lie over chips.
  const order = drawn.toSorted((a, b) => b.part.legs.length - a.part.legs.length);
  const parts = order
    .map(
      ({ part, svg }) =>
        `<g class="bb-part" data-component="${escapeXml(part.name)}" data-kind="${part.kind}"><title>${escapeXml(partTitle(layout, part))}</title>${svg}</g>`,
    )
    .join('');
  // Wires are routed around bodies and clear of every leg, so they lie over the parts without hiding one.
  // A net with no name of its own is named by the first pin on it.
  const pinOf = new Map<string, string>();
  for (const part of layout.parts) {
    for (const leg of part.legs) {
      const net = layout.portNets.get(leg.sourcePort);
      if (net !== undefined && !pinOf.has(net)) {
        pinOf.set(net, `${part.name}.${leg.label}`);
      }
    }
  }
  const netName = (net: string): string =>
    layout.netNames.get(net) ??
    layout.rails.find((rail) => rail.net === net)?.label ??
    (pinOf.has(net) ? `net of ${pinOf.get(net)!}` : 'unnamed net');
  const wires = layout.wires
    .map((wire) =>
      drawWire(
        wire.path,
        wire.color,
        `Wire, ${netName(wire.net)}: ${holeName(layout, wire.from)} → ${holeName(layout, wire.to)}`,
      ),
    )
    .join('');
  const boards = Array.from({ length: layout.boards }, (_, board) => drawBoard(layout, board)).join('');
  const supplies = layout.supplies.map((supply, index) => drawSupply(supply, layout, index)).join('');
  const marks = polarityMarks(layout, drawn);
  const polarity = marks.map((at) => plusMark(at)).join('');
  const labels = options.labels === false ? '' : drawLabels(layout, drawn, marks) + drawRailLabels(layout);
  const matrix = [scale, 0, 0, scale, margin.left * scale, margin.top * scale].join(',');
  const extent = [0, 0, contentWidth, contentHeight].map((value) => fmt(value)).join(' ');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(width)}" height="${fmt(height)}" viewBox="0 0 ${fmt(width)} ${fmt(height)}" ` +
    `role="img" aria-label="${escapeXml(`Breadboard view: ${layout.parts.length} parts and ${layout.wires.length} wires on ${layout.boards > 1 ? `${layout.boards} ` : ''}${spec.name}${layout.boards > 1 ? 's' : ''}`)}" ` +
    `data-real-to-screen-transform="matrix(${matrix})" data-stroke-scaling="physical" data-tau-board-extent="${extent}" data-tau-breadboard="${spec.name}">` +
    `<rect width="100%" height="100%" fill="#eef0f3"/>` +
    `<g transform="scale(${scale}) translate(${fmt(margin.left)} ${fmt(margin.top)})">${defs()}${boards}${supplies}${parts}${wires}${polarity}${labels}</g></svg>`;
  const connected = JSON.stringify(breadboardConnectivity(layout)) === JSON.stringify(expectedConnectivity(layout));
  return { svg, skipped: layout.skipped, connected };
};
