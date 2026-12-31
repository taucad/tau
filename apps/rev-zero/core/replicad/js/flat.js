// The flat patterns of a model's parts as one DXF file, which is what a laser cutter's program reads.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, typescript/restrict-plus-operands -- Models have no types here. */

/** Between two patterns, and the height of what is written beside them. */
const apart = 20;
const letters = 3;
// Numbers of AutoCAD's colours: 7 is black or white, whichever the page is not.
const layers = { CUT: 7, BEND_UP: 5, BEND_DOWN: 1, NOTES: 8 };

/** One entry of the file for each pair of a code and a value. */
const lines = (...pairs) => pairs.map(([code, value]) => `${code}\n${value}\n`).join('');
const number = (value) => (Math.round(value * 1e6) / 1e6 || 0).toFixed(6);
const point = (x, y, code = 10) => [
  [code, number(x)],
  [code + 10, number(y)],
  [code + 20, '0.0'],
];
/** This old form of the file is read everywhere and knows only ASCII. */
const ascii = (text) =>
  [...text.replaceAll(/[\n\r]+/g, ' ').replaceAll('%%', '% %')]
    .map((letter) => {
      const code = letter.codePointAt(0);
      return code >= 32 && code < 127
        ? letter
        : code < 65_536
          ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
          : '?';
    })
    .join('');
const written = (text, [x, y], turn = 0) =>
  lines([0, 'TEXT'], [8, 'NOTES'], ...point(x, y), [40, number(letters)], [1, text], [50, number(turn)]);
const degrees = (angle) => ((angle * 180) / Math.PI + 360) % 360;

/** Straight edges and arcs stay what they are. Any other curve becomes short straight pieces. */
const drawn = (edge, dx, dy) => {
  const at = (share) => {
    const { x, y } = edge.pointAt(share);
    return [x + dx, y + dy];
  };
  const [from, to] = [at(0), at(1)];
  if (edge.geomType === 'LINE') {
    return lines([0, 'LINE'], [8, 'CUT'], ...point(...from), ...point(...to, 11));
  }
  if (edge.geomType === 'CIRCLE') {
    const isWhole = Math.hypot(to[0] - from[0], to[1] - from[1]) < 1e-6;
    // Three points of a circle give its middle. A whole one ends where it begins, so there they are thirds.
    const [a, b, c] = isWhole ? [from, at(1 / 3), at(2 / 3)] : [from, at(0.5), to];
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]];
    const twice = 2 * (ux * vy - uy * vx);
    const [u, v] = [ux * ux + uy * uy, vx * vx + vy * vy];
    const [x, y] = [a[0] + (vy * u - uy * v) / twice, a[1] + (ux * v - vx * u) / twice];
    const radius = Math.hypot(a[0] - x, a[1] - y);
    if (isWhole) {
      return lines([0, 'CIRCLE'], [8, 'CUT'], ...point(x, y), [40, number(radius)]);
    }
    // An arc in the file always runs against the clock.
    const [first, last] = twice > 0 ? [a, c] : [c, a];
    const turn = ([px, py]) => number(degrees(Math.atan2(py - y, px - x)));
    return lines([0, 'ARC'], [8, 'CUT'], ...point(x, y), [40, number(radius)], [50, turn(first)], [51, turn(last)]);
  }
  const count = Math.min(400, Math.max(16, Math.ceil(edge.length / 0.5)));
  let all = lines([0, 'POLYLINE'], [8, 'CUT'], [66, 1], ...point(0, 0), [70, 0]);
  for (let i = 0; i <= count; i++) {
    all += lines([0, 'VERTEX'], [8, 'CUT'], ...point(...at(i / count)));
  }
  return all + lines([0, 'SEQEND'], [8, 'CUT']);
};

const bend = ({ from, to, up, angle, radius }, dx, dy) => {
  const [x, y, x2, y2] = [from[0] + dx, from[1] + dy, to[0] + dx, to[1] + dy];
  const layer = up ? 'BEND_UP' : 'BEND_DOWN';
  // Never upside down, and just beside the line.
  let turn = Math.atan2(y2 - y, x2 - x);
  const isBackwards = Math.cos(turn) < -1e-9 || (Math.abs(Math.cos(turn)) <= 1e-9 && Math.sin(turn) < 0);
  const [sx, sy] = isBackwards ? [x2, y2] : [x, y];
  turn += isBackwards ? Math.PI : 0;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const words = `${up ? 'UP' : 'DOWN'} ${Number(angle.toFixed(2))}%%d R${Number(radius.toFixed(2))}`;
  return (
    lines([0, 'LINE'], [8, layer], ...point(x, y), ...point(x2, y2, 11)) +
    written(words, [sx + 5 * c - s, sy + 5 * s + c], degrees(turn))
  );
};

/**
 * For each of `parts` a line with the two sides of the sheet it is cut from and how thick that is, in millimetres. The
 * line is empty for a part that is no sheet metal, or that cannot be laid flat.
 */
export const sides = (parts) => {
  const known = new Map([[undefined, '']]);
  const measured = (sheet) => {
    try {
      const { face, thickness } = sheet.pattern();
      const [[x0, y0], [x1, y1]] = face.boundingBox.bounds;
      return [x1 - x0, y1 - y0, thickness].join(' ');
    } catch {
      return '';
    }
  };
  return parts
    .map(({ flat: sheet }) => {
      if (!known.has(sheet)) {
        known.set(sheet, measured(sheet));
      }
      return known.get(sheet);
    })
    .join('\n');
};

/** `parts` are what the model gave. A part that is there several times has one pattern, with how many are needed. */
export const flat = (parts) => {
  const patterns = new Map();
  for (const { flat: sheet, name = 'Part' } of parts) {
    if (sheet) {
      const known = patterns.get(sheet);
      patterns.set(sheet, { name: known?.name ?? String(name), count: (known?.count ?? 0) + 1 });
    }
  }
  if (patterns.size === 0) {
    throw new Error('This model has no flat pattern yet. Ask for one');
  }
  let body = '';
  let left = 0;
  for (const [sheet, { name, count }] of patterns) {
    const { face, bends, thickness } = sheet.pattern();
    const [[x0, y0], [x1]] = face.boundingBox.bounds;
    const [dx, dy] = [left - x0, -y0];
    for (const wire of face.wires) {
      for (const edge of wire.edges) {
        body += drawn(edge, dx, dy);
      }
    }
    for (const one of bends) {
      body += bend(one, dx, dy);
    }
    body += written(`${ascii(name)}, ${Number(thickness.toFixed(3))} mm, ${count} x`, [left, -3 * letters]);
    left += x1 - x0 + apart;
  }
  const names = Object.entries(layers).map(([name, color]) =>
    lines([0, 'LAYER'], [2, name], [70, 0], [62, color], [6, 'CONTINUOUS']),
  );
  return (
    lines([0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1009'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']) +
    lines([0, 'SECTION'], [2, 'TABLES']) +
    lines(
      [0, 'TABLE'],
      [2, 'LTYPE'],
      [70, 1],
      [0, 'LTYPE'],
      [2, 'CONTINUOUS'],
      [70, 0],
      [3, 'Solid line'],
      [72, 65],
      [73, 0],
      [40, '0.0'],
      [0, 'ENDTAB'],
    ) +
    lines([0, 'TABLE'], [2, 'LAYER'], [70, names.length]) +
    names.join('') +
    lines([0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']) +
    body +
    lines([0, 'ENDSEC'], [0, 'EOF'])
  );
};
