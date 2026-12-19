/**
 * A `.kicad_mod` footprint as tscircuit footprint circuit JSON: the platform's `footprintFileParserMap.kicad_mod`.
 *
 * Reads KiCad's S-expression footprint format (the `footprint` form and the older `module` form) and keeps what
 * places a part: its pads, numbered as KiCad numbers them so `pin1`… and `1`… port hints connect, its unplated
 * holes and its silkscreen lines, arcs and circles. Text, polygons, fabrication and courtyard graphics, and the
 * footprint's own 3D model reference are not read. KiCad's Y axis points down and tscircuit's up, so every Y is negated;
 * KiCad pad angles are counter-clockwise as drawn, as tscircuit's are. A silkscreen arc becomes a path traced through
 * points on it ({@link arcPoints}); a circle stays a circle.
 */

import { arcPoints } from '#engine/arcs.js';
import type { ArcPoint } from '#engine/arcs.js';

type Expression = string | Expression[];

/** One footprint element as `createComponentsFromCircuitJson` reads it. */
export type KicadFootprintElement = { type: string } & Record<string, unknown>;

const tokenPattern = /\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))/suy;

/**
 * The S-expression tree of a KiCad file.
 * @param text - The file's text.
 * @returns The top-level form.
 */
const parseExpression = (text: string): Expression => {
  const stack: Expression[][] = [[]];
  tokenPattern.lastIndex = 0;
  while (tokenPattern.lastIndex < text.length) {
    const offset = tokenPattern.lastIndex;
    const match = tokenPattern.exec(text);
    if (!match) {
      // A failed sticky match resets `lastIndex`, so the offset is kept from before it.
      if (text.slice(offset).trim() === '') {
        break;
      }
      throw new SyntaxError(`Unreadable KiCad footprint text at offset ${offset}.`);
    }
    const [, open, close, quoted, atom] = match;
    if (open) {
      const list: Expression[] = [];
      stack.at(-1)!.push(list);
      stack.push(list);
    } else if (close) {
      if (stack.length === 1) {
        throw new SyntaxError('A KiCad footprint closes a list it never opened.');
      }
      stack.pop();
    } else {
      stack.at(-1)!.push(quoted === undefined ? atom! : quoted.replaceAll(/\\(.)/gu, '$1'));
    }
  }
  if (stack.length !== 1) {
    throw new SyntaxError('A KiCad footprint ends inside an open list.');
  }
  const [root] = stack[0]!;
  if (!Array.isArray(root)) {
    throw new SyntaxError('A KiCad footprint must be one parenthesised form.');
  }
  return root;
};

const head = (expression: Expression): string | undefined =>
  Array.isArray(expression) && typeof expression[0] === 'string' ? expression[0] : undefined;

const children = (form: Expression[], name: string): Expression[][] =>
  form.filter((child): child is Expression[] => head(child) === name);

const child = (form: Expression[], name: string): Expression[] | undefined => children(form, name)[0];

const numbers = (form: Expression[] | undefined): number[] =>
  (form ?? [])
    .slice(1)
    .flatMap((value) =>
      typeof value === 'string' && value !== '' && Number.isFinite(Number(value)) ? [Number(value)] : [],
    );

const atoms = (form: Expression[] | undefined): string[] =>
  (form ?? []).slice(1).filter((value): value is string => typeof value === 'string');

// Adding zero turns a negated zero into zero.
const round = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;

/** Whether an angle in degrees is a whole number of half turns, or of quarter turns. */
const turns = (angle: number) => ({
  half: Math.abs(angle % 180) < 1e-9,
  quarter: Math.abs(angle % 90) < 1e-9,
});

type Pad = {
  number: string;
  kind: string;
  shape: string;
  x: number;
  y: number;
  angle: number;
  width: number;
  height: number;
  layer: 'top' | 'bottom';
  roundRatio: number | undefined;
  drill: { width: number; height: number } | undefined;
};

const readPad = (form: Expression[]): Pad | undefined => {
  const [, number, kind, shape] = form;
  if (typeof number !== 'string' || typeof kind !== 'string' || typeof shape !== 'string') {
    return undefined;
  }
  const [x = 0, y = 0, angle = 0] = numbers(child(form, 'at'));
  const [width = 0, height = width] = numbers(child(form, 'size'));
  const layers = atoms(child(form, 'layers'));
  const drillForm = child(form, 'drill');
  const drillValues = numbers(drillForm);
  const oval = atoms(drillForm).includes('oval');
  const [drillWidth = 0, drillHeight = drillWidth] = drillValues;
  return {
    number,
    kind,
    shape,
    x,
    y: -y,
    angle,
    width,
    height,
    layer:
      layers.some((layer) => layer.startsWith('F.') || layer.startsWith('*.')) || layers.length === 0
        ? 'top'
        : 'bottom',
    roundRatio: numbers(child(form, 'roundrect_rratio'))[0],
    drill: drillForm ? { width: drillWidth, height: oval ? drillHeight : drillWidth } : undefined,
  };
};

/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */

const smdPad = (pad: Pad, id: string, portHints: string[]): KicadFootprintElement | undefined => {
  const { half, quarter } = turns(pad.angle);
  // A quarter turn swaps the pad's sides; any other angle keeps them and rotates the pad.
  const [width, height] = quarter && !half ? [pad.height, pad.width] : [pad.width, pad.height];
  const base = {
    type: 'pcb_smtpad',
    pcb_smtpad_id: id,
    x: round(pad.x),
    y: round(pad.y),
    layer: pad.layer,
    port_hints: portHints,
  };
  switch (pad.shape) {
    case 'circle': {
      return { ...base, shape: 'circle', radius: round(pad.width / 2) };
    }
    case 'oval': {
      return quarter
        ? {
            ...base,
            shape: 'pill',
            width: round(width),
            height: round(height),
            radius: round(Math.min(width, height) / 2),
          }
        : {
            ...base,
            shape: 'rotated_pill',
            width: round(pad.width),
            height: round(pad.height),
            radius: round(Math.min(pad.width, pad.height) / 2),
            ccw_rotation: pad.angle,
          };
    }
    case 'rect':
    case 'roundrect': {
      const radius =
        pad.shape === 'roundrect'
          ? {
              rect_border_radius: round((pad.roundRatio ?? 0.25) * Math.min(pad.width, pad.height)),
            }
          : {};
      return quarter
        ? {
            ...base,
            shape: 'rect',
            width: round(width),
            height: round(height),
            ...radius,
          }
        : {
            ...base,
            shape: 'rotated_rect',
            width: round(pad.width),
            height: round(pad.height),
            ccw_rotation: pad.angle,
            ...radius,
          };
    }
    default: {
      return undefined;
    }
  }
};

const throughHolePad = (pad: Pad, id: string, portHints: string[]): KicadFootprintElement | undefined => {
  const drill = pad.drill ?? {
    width: Math.min(pad.width, pad.height) / 2,
    height: Math.min(pad.width, pad.height) / 2,
  };
  const { half, quarter } = turns(pad.angle);
  const swap = quarter && !half;
  const [width, height] = swap ? [pad.height, pad.width] : [pad.width, pad.height];
  const [holeWidth, holeHeight] = swap ? [drill.height, drill.width] : [drill.width, drill.height];
  const base = {
    type: 'pcb_plated_hole',
    pcb_plated_hole_id: id,
    x: round(pad.x),
    y: round(pad.y),
    layers: ['top', 'bottom'],
    port_hints: portHints,
  };
  if (pad.shape === 'circle' && drill.width === drill.height) {
    return {
      ...base,
      shape: 'circle',
      hole_diameter: round(drill.width),
      outer_diameter: round(pad.width),
    };
  }
  if ((pad.shape === 'rect' || pad.shape === 'roundrect') && drill.width === drill.height) {
    return {
      ...base,
      shape: 'circular_hole_with_rect_pad',
      hole_shape: 'circle',
      pad_shape: 'rect',
      hole_diameter: round(drill.width),
      rect_pad_width: round(width),
      rect_pad_height: round(height),
    };
  }
  return {
    ...base,
    shape: 'pill',
    hole_width: round(holeWidth),
    hole_height: round(holeHeight),
    outer_width: round(width),
    outer_height: round(height),
  };
};

/**
 * A silkscreen graphic's side and stroke width.
 * @param form - The graphic's form.
 * @returns Its side and stroke width; `undefined` off the silkscreen.
 */
const silkscreenStroke = (form: Expression[]): { layer: 'top' | 'bottom'; width: number } | undefined => {
  const layer = atoms(child(form, 'layer'))[0];
  if (layer !== 'F.SilkS' && layer !== 'B.SilkS') {
    return undefined;
  }
  const stroke = child(form, 'stroke');
  return { layer: layer === 'F.SilkS' ? 'top' : 'bottom', width: numbers(child(stroke ?? form, 'width'))[0] ?? 0.12 };
};

/**
 * A point of a form's child, Y flipped up.
 * @param form - The form.
 * @param name - The child holding the point.
 * @returns The point; `undefined` without one.
 */
const pointOf = (form: Expression[], name: string): ArcPoint | undefined => {
  const [x, y] = numbers(child(form, name));
  return x === undefined || y === undefined ? undefined : { x, y: -y };
};

/**
 * The angle of a point about a centre.
 * @param center - The centre.
 * @param point - The point.
 * @returns The angle in radians, counter-clockwise from +x.
 */
const angleAbout = (center: ArcPoint, point: ArcPoint): number => Math.atan2(point.y - center.y, point.x - center.x);

/**
 * The arc of an `fp_arc`, Y flipped up: from its start through its mid point to its end (KiCad 6 and later), or about
 * its centre `start` from its `end` by `angle` degrees, clockwise as drawn (KiCad 5 and earlier).
 * @param form - The `fp_arc` form.
 * @returns The arc's start and its points after it; `undefined` when it is unreadable or degenerate.
 */
const arcOf = (form: Expression[]): ArcPoint[] | undefined => {
  const [start, mid, end] = [pointOf(form, 'start'), pointOf(form, 'mid'), pointOf(form, 'end')];
  if (!start || !end) {
    return undefined;
  }
  if (!mid) {
    const angle = numbers(child(form, 'angle'))[0];
    if (angle === undefined) {
      return undefined;
    }
    // KiCad 5: `start` is the centre and `end` the arc's start; clockwise as drawn is negative with Y up.
    const radius = Math.hypot(end.x - start.x, end.y - start.y);
    const sweep = (-angle * Math.PI) / 180;
    return radius > 0 && sweep !== 0
      ? [end, ...arcPoints({ center: start, radius, start: angleAbout(start, end), sweep })]
      : undefined;
  }
  // The centre of the circle through the three points.
  const d = 2 * (start.x * (mid.y - end.y) + mid.x * (end.y - start.y) + end.x * (start.y - mid.y));
  if (Math.abs(d) < 1e-12) {
    return undefined;
  }
  const squares = [start, mid, end].map(({ x, y }) => x * x + y * y) as [number, number, number];
  const center = {
    x: (squares[0] * (mid.y - end.y) + squares[1] * (end.y - start.y) + squares[2] * (start.y - mid.y)) / d,
    y: (squares[0] * (end.x - mid.x) + squares[1] * (start.x - end.x) + squares[2] * (mid.x - start.x)) / d,
  };
  const turn = 2 * Math.PI;
  const from = angleAbout(center, start);
  const counterClockwise = (to: number): number => (((to - from) % turn) + turn) % turn;
  const sweep = counterClockwise(angleAbout(center, end));
  // Counter-clockwise when the mid point comes before the end that way round, else clockwise.
  const signed = counterClockwise(angleAbout(center, mid)) < sweep ? sweep : sweep - turn;
  return [
    start,
    ...arcPoints({ center, radius: Math.hypot(start.x - center.x, start.y - center.y), start: from, sweep: signed }),
  ];
};

const silkscreenLine = (form: Expression[], id: string): KicadFootprintElement | undefined => {
  const stroke = silkscreenStroke(form);
  if (!stroke) {
    return undefined;
  }
  const [x1 = 0, y1 = 0] = numbers(child(form, 'start'));
  const [x2 = 0, y2 = 0] = numbers(child(form, 'end'));
  return {
    type: 'pcb_silkscreen_path',
    pcb_silkscreen_path_id: id,
    layer: stroke.layer,
    route: [
      { x: round(x1), y: round(-y1) },
      { x: round(x2), y: round(-y2) },
    ],
    stroke_width: stroke.width,
  };
};

const silkscreenArc = (form: Expression[], id: string): KicadFootprintElement | undefined => {
  const stroke = silkscreenStroke(form);
  const points = stroke ? arcOf(form) : undefined;
  return stroke && points
    ? {
        type: 'pcb_silkscreen_path',
        pcb_silkscreen_path_id: id,
        layer: stroke.layer,
        route: points.map(({ x, y }) => ({ x: round(x), y: round(y) })),
        stroke_width: stroke.width,
      }
    : undefined;
};

const silkscreenCircle = (form: Expression[], id: string): KicadFootprintElement | undefined => {
  const stroke = silkscreenStroke(form);
  const [center, end] = [pointOf(form, 'center'), pointOf(form, 'end')];
  if (!stroke || !center || !end) {
    return undefined;
  }
  const fill = atoms(child(form, 'fill'))[0];
  return {
    type: 'pcb_silkscreen_circle',
    pcb_silkscreen_circle_id: id,
    layer: stroke.layer,
    center: { x: round(center.x), y: round(center.y) },
    radius: round(Math.hypot(end.x - center.x, end.y - center.y)),
    stroke_width: stroke.width,
    ...(fill === 'solid' || fill === 'yes' ? { is_filled: true } : {}),
  };
};

/** The readers of the silkscreen graphics kept, by form. */
const silkscreenReaders: Record<string, (form: Expression[], id: string) => KicadFootprintElement | undefined> = {
  fp_line: silkscreenLine,
  fp_arc: silkscreenArc,
  fp_circle: silkscreenCircle,
};

/**
 * The footprint circuit JSON of a `.kicad_mod` file.
 * @param text - The file's text.
 * @returns Pads, plated and unplated holes and silkscreen lines, arcs and circles, each with its own id.
 * @throws {SyntaxError} When the text is not a KiCad footprint.
 */
export const parseKicadFootprint = (text: string): KicadFootprintElement[] => {
  const root = parseExpression(text);
  const kind = head(root);
  if (kind !== 'footprint' && kind !== 'module') {
    throw new SyntaxError(`Expected a KiCad footprint, found "(${kind ?? '…'}".`);
  }
  const elements: KicadFootprintElement[] = [];
  let index = 0;
  for (const form of root) {
    if (!Array.isArray(form)) {
      continue;
    }
    const id = `kicad_mod_${index++}`;
    const silkscreen = silkscreenReaders[head(form) ?? ''];
    if (silkscreen) {
      const graphic = silkscreen(form, id);
      if (graphic) {
        elements.push(graphic);
      }
      continue;
    }
    if (head(form) !== 'pad') {
      continue;
    }
    const pad = readPad(form);
    if (!pad) {
      continue;
    }
    const portHints = pad.number === '' ? [] : [pad.number];
    const element =
      pad.kind === 'smd'
        ? smdPad(pad, id, portHints)
        : pad.kind === 'thru_hole'
          ? throughHolePad(pad, id, portHints)
          : pad.kind === 'np_thru_hole'
            ? {
                type: 'pcb_hole',
                pcb_hole_id: id,
                hole_shape: 'circle',
                hole_diameter: round(pad.drill?.width ?? pad.width),
                x: round(pad.x),
                y: round(pad.y),
              }
            : undefined;
    if (element) {
      elements.push(element);
    }
  }
  return elements;
};

/* eslint-enable @typescript-eslint/naming-convention -- end of circuit JSON field names. */
