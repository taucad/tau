/**
 * The assembly view: circuit-to-svg's assembly drawing of one side of the board, in the PCB view's colours.
 *
 * - Only the viewed side's parts and pads are drawn; holes go through the board and show on both sides. The bottom is
 *   seen from below, mirrored left to right as the PCB view mirrors it, and declares the mirrored matrix.
 * - Each part shows the converter's outline and pin-1 mark (the mark sits at the part's pin 1, and parts whose pins are
 *   interchangeable get none), with its designator and value over it. The value is the schematic's, else the
 *   manufacturer part number. Each label fits inside its part, then a small one grows toward the smallest legible size
 *   as far as it stays clear of other labels and pin-1 marks; where designator and value cannot reach that size
 *   together and the designator alone grows larger, the designator is drawn alone, carrying the value as data. Labels
 *   are drawn after mirroring, so they read on both sides.
 * - The board is filled with the side's solder mask on the PCB view's surround, its cutouts (`pcb_cutout`, which the
 *   converter does not draw) cut through to the surround with true circles, rounded rectangles and slots. Outlines,
 *   pin-1 marks and labels take
 *   the side's silkscreen colour when it reaches 4.5:1 against the mask, else the darker or lighter ink that contrasts
 *   most; each label is haloed in the mask colour, so it keeps that contrast over pads and outlines.
 * - The scale is declared as the PCB view declares it (`withPcbScale`): board millimetres to SVG pixels, physical stroke
 *   widths and the board's extent, so the viewer's grid, board readout and zoom read the same as on the PCB view.
 */

import { convertCircuitJsonToAssemblySvg } from 'circuit-to-svg';
import type { AnyCircuitElement } from 'circuit-json';

import { contrastingInk, contrastRatio, cssRgb, mirrored, withPcbScale } from '#engine/pcb-view.js';
import { parseCssColor } from '#board-colors.js';
import type { Rgb } from '#board-colors.js';
import { pcbPaletteOptions } from '#svg-themes.js';
import type { PcbSide } from '#svg-themes.js';

/** The assembly view's options, as the kernel's `assemblyViewOptionsSchema` declares them. */
export type AssemblyViewOptions = {
  side?: PcbSide | undefined;
};

type Element = { type: string } & Record<string, unknown>;

type Point = { x: number; y: number };

/** The least contrast a label keeps against the mask behind it (WCAG AA for text). */
export const minimumLabelContrast = 4.5;

/** The converter's drawing width in pixels; the height follows the board's aspect. */
const drawingWidth = 800;

/** The converter's margin around the board, in millimetres, each side. */
const drawingMargin = 1;

/** Outline and pin-1 line width, in millimetres: a fine assembly-drawing line. */
const outlineWidth = 0.1;

/** The element types the drawing reads. */
const drawnTypes = new Set([
  'pcb_board',
  'pcb_component',
  'pcb_smtpad',
  'pcb_hole',
  'pcb_plated_hole',
  'pcb_port',
  'source_component',
]);

const text = (element: Element, key: string): string | undefined => {
  const value = element[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
};

const sideOf = (element: Element): PcbSide => (element['layer'] === 'bottom' ? 'bottom' : 'top');

/**
 * The circuit JSON the converter draws for one side: the board, holes, that side's parts and pads, and each part's
 * ports with pin 1 first, because the converter marks the part's first listed port as pin 1.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param side - The side viewed.
 * @returns The elements to draw, a new array: the converter sorts its input in place.
 */
const sideElements = (circuitJson: readonly Element[], side: PcbSide): Element[] => {
  const pinOne = new Set(
    circuitJson
      .filter((element) => element.type === 'source_port' && element['pin_number'] === 1)
      .map((element) => element['source_port_id']),
  );
  const drawn = circuitJson.filter(
    (element) =>
      drawnTypes.has(element.type) &&
      ((element.type !== 'pcb_component' && element.type !== 'pcb_smtpad') || sideOf(element) === side),
  );
  const isPinOne = (element: Element): boolean => element.type === 'pcb_port' && pinOne.has(element['source_port_id']);
  return [...drawn.filter((element) => isPinOne(element)), ...drawn.filter((element) => !isPinOne(element))];
};

/** The parts placed on a side, each with its designator, value, centre and size in millimetres. */
type PlacedPart = {
  component: string;
  designator: string;
  value?: string;
  center: Point;
  width: number;
  height: number;
};

/**
 * The parts on the viewed side, as the labels name them.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param side - The side viewed.
 * @returns The parts, in circuit order.
 */
export const placedParts = (circuitJson: readonly Element[], side: PcbSide): PlacedPart[] => {
  const sources = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['source_component_id'], element]),
  );
  const schematicValues = new Map(
    circuitJson
      .filter((element) => element.type === 'schematic_component')
      .map((element) => [element['source_component_id'], text(element, 'symbol_display_value')]),
  );
  return circuitJson.flatMap((element) => {
    const center = element['center'] as Point | undefined;
    const { width, height } = element as { width?: unknown; height?: unknown };
    if (
      element.type !== 'pcb_component' ||
      sideOf(element) !== side ||
      center === undefined ||
      typeof width !== 'number' ||
      typeof height !== 'number'
    ) {
      return [];
    }
    const sourceId = element['source_component_id'];
    const source = sources.get(sourceId);
    const designator = (source && (text(source, 'display_name') ?? text(source, 'name'))) ?? '';
    const value = schematicValues.get(sourceId) ?? (source && text(source, 'manufacturer_part_number'));
    return [{ component: String(element['pcb_component_id']), designator, value, center, width, height }];
  });
};

/** The view's colours: the board's mask, the surround, the ink for outlines and labels, and the side's copper. */
type AssemblyColors = { mask: Rgb; ink: Rgb; surround: string; copper: string; drill: string; edge: string };

/**
 * The view's colours, from the PCB view's fabrication palette for the side.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param side - The side viewed.
 * @returns The colours.
 */
export const assemblyColors = (circuitJson: readonly Element[], side: PcbSide): AssemblyColors => {
  const { colorOverrides = {}, backgroundColor = 'rgb(92, 94, 98)' } = pcbPaletteOptions({ side }, circuitJson);
  const pick = (key: string, layer?: PcbSide): string => {
    const entry = colorOverrides[key] as Record<string, string> | string | undefined;
    return (typeof entry === 'string' ? entry : entry?.[layer ?? 'top']) ?? 'rgb(0, 0, 0)';
  };
  // The palette passes the viewed side's mask in the converter's top slot.
  const mask = parseCssColor(pick('soldermask'), {}) ?? [0, 0, 0];
  const silk = parseCssColor(pick('silkscreen', side), {}) ?? contrastingInk(mask);
  return {
    mask,
    ink: contrastRatio([silk, mask]) >= minimumLabelContrast ? silk : contrastingInk(mask),
    surround: backgroundColor,
    copper: pick('copper', side),
    drill: pick('drill'),
    edge: pick('boardOutline'),
  };
};

/**
 * The theme: replaces the converter's light-paper CSS. CSS outranks the converter's presentation attributes.
 *
 * @param colors - The view's colours.
 * @param pixelsPerMillimetre - The drawing's scale.
 * @returns The CSS.
 */
const assemblyCss = (colors: AssemblyColors, pixelsPerMillimetre: number): string => {
  const mask = cssRgb(colors.mask);
  const ink = cssRgb(colors.ink);
  const line = (outlineWidth * pixelsPerMillimetre).toFixed(3);
  return [
    `.pcb-board { fill: ${mask}; stroke: ${colors.edge}; stroke-opacity: 1; }`,
    `.assembly-component { fill: none; stroke: ${ink}; stroke-width: ${line}px; stroke-dasharray: none; }`,
    `.assembly-pin1-indicator { fill: ${ink}; }`,
    `.assembly-pad, .assembly-hole-outer, .assembly-hole-outer-pad { fill: ${colors.copper}; }`,
    `.assembly-hole, .assembly-hole-inner { fill: ${colors.drill}; }`,
    `.tau-assembly-designator, .tau-assembly-value { fill: ${ink}; stroke: ${mask}; stroke-width: 0.22em; ` +
      'stroke-linejoin: round; paint-order: stroke; font-family: Arial, Helvetica, sans-serif; ' +
      'text-anchor: middle; dominant-baseline: central; }',
    '.tau-assembly-designator { font-weight: 700; }',
  ].join(' ');
};

/**
 * The board's cutouts in drawing pixels, filled with the surround and edged as the board is: circles and rounded
 * rectangles as SVG circles and rounded rects, polygons, and a routed slot as a round-capped stroke of its width. A
 * perforated path (`slot_length`, `space_between_slots`) is not drawn.
 *
 * @param elements - The settled circuit JSON.
 * @param view - The drawing's scale and colours.
 * @returns The cutouts' SVG elements.
 */
const cutoutsSvg = (
  elements: readonly Element[],
  { scale: [a, d, translateX, translateY], colors }: { scale: Scale; colors: AssemblyColors },
): string => {
  const at = (point: unknown): [number, number] => {
    const { x = 0, y = 0 } = (point ?? {}) as { x?: number; y?: number };
    return [a * x + translateX, d * y + translateY];
  };
  const size = (key: string, element: Element): number => {
    const value = element[key];
    return typeof value === 'number' && Number.isFinite(value) ? Math.abs(a) * value : 0;
  };
  const line = (outlineWidth * Math.abs(a)).toFixed(3);
  const paint = `fill="${colors.surround}" stroke="${colors.edge}" stroke-width="${line}" data-type="pcb_cutout"`;
  return elements
    .filter((element) => element.type === 'pcb_cutout')
    .map((cutout) => {
      const [cx, cy] = at(cutout['center']);
      switch (cutout['shape']) {
        case 'circle': {
          return `<circle class="tau-assembly-cutout" cx="${cx}" cy="${cy}" r="${size('radius', cutout)}" ${paint}/>`;
        }
        case 'rect': {
          const [width, height] = [size('width', cutout), size('height', cutout)];
          const radius = Math.min(size('corner_radius', cutout), width / 2, height / 2);
          const rotation = typeof cutout['rotation'] === 'number' ? cutout['rotation'] : 0;
          return (
            `<rect class="tau-assembly-cutout" x="${cx - width / 2}" y="${cy - height / 2}" width="${width}" ` +
            `height="${height}" rx="${radius}" ry="${radius}" transform="rotate(${-rotation} ${cx} ${cy})" ${paint}/>`
          );
        }
        case 'polygon': {
          const points = ((cutout['points'] as unknown[] | undefined) ?? []).map((point) => at(point).join(','));
          return `<polygon class="tau-assembly-cutout" points="${points.join(' ')}" ${paint}/>`;
        }
        case 'path': {
          if (cutout['slot_length'] !== undefined || cutout['space_between_slots'] !== undefined) {
            return '';
          }
          const points = ((cutout['route'] as unknown[] | undefined) ?? []).map((point) => at(point).join(','));
          return (
            `<polyline class="tau-assembly-cutout" points="${points.join(' ')}" fill="none" stroke="${colors.surround}" ` +
            `stroke-width="${size('slot_width', cutout)}" stroke-linecap="round" stroke-linejoin="round" data-type="pcb_cutout"/>`
          );
        }
        default: {
          return '';
        }
      }
    })
    .join('');
};

const escapeXml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The drawing's board-to-pixel matrix, as `withPcbScale` declared it: `[a, d, e, f]`. */
type Scale = readonly [a: number, d: number, translateX: number, translateY: number];

const scaleOf = (svg: string): Scale | undefined => {
  const values = /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(svg)?.[1]?.split(',').map(Number);
  if (values?.length !== 6) {
    return undefined;
  }
  return [values[0] ?? 0, values[3] ?? 0, values[4] ?? 0, values[5] ?? 0];
};

/** Character advance of a bold sans-serif face, in ems, for fitting labels into their part. */
const characterAdvance = 0.62;

/** The value line's size against the designator's. */
const valueScale = 0.75;

/** Line spacing, in ems. */
const lineHeight = 1.2;

/** The largest label, in millimetres. */
const largestLabel = 1.5;

/**
 * The smallest label each part grows toward, in millimetres: legible at fit zoom on a board a few centimetres across,
 * where a label fitted into an 0402 part (1 by 0.5 mm) comes out about 0.2 mm tall. A label fitted smaller grows
 * toward it only as far as it stays clear of every other label and every pin-1 mark, free to run past its own outline.
 */
export const smallestLabel = 0.8;

/**
 * A character's advance in ems, for keeping labels apart: its advance in a bold sans-serif face, rounded up
 * (Arial Bold: capitals 0.61 to 0.78 em, M and W wider, figures and most lower case 0.56 to 0.61 em).
 *
 * @param character - One character.
 * @returns Its advance, in ems.
 */
const characterWidth = (character: string): number => {
  if (/[MWmw]/u.test(character)) {
    return 0.95;
  }
  if (/[Iijlftr]/u.test(character)) {
    return 0.4;
  }
  if (/[A-ZΩ]/u.test(character)) {
    return 0.78;
  }
  return /[\p{L}\p{N}_]/u.test(character) ? 0.62 : 0.4;
};

/**
 * A label's width in ems, for keeping labels apart.
 *
 * @param label - The text.
 * @returns Its width, in ems.
 */
const textWidth = (label: string): number => {
  let width = 0;
  for (const character of label) {
    width += characterWidth(character);
  }
  return width;
};

/** The step, in millimetres, by which labels grow together toward {@link smallestLabel}. */
const growthStep = 0.01;

/** Half a line's glyph height, in ems, with the label's halo (half its 0.22 em stroke) around it. */
const halfLineClearance = 0.6 + 0.11;

/** A box in the drawing's pixels. */
type Box = { left: number; right: number; top: number; bottom: number };

const overlaps = (box: Box, other: Box): boolean =>
  box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom;

/** One part's label: where it sits, whether its value is drawn, and its designator's size in millimetres. */
type PartLabel = {
  part: PlacedPart;
  x: number;
  y: number;
  turned: boolean;
  withValue: boolean;
  size: number;
};

/**
 * The box a label covers at a size, halo included.
 *
 * @param label - The label.
 * @param size - The designator's size, in millimetres.
 * @param pixelsPerMillimetre - The drawing's scale.
 * @returns The box.
 */
const labelBox = (label: PartLabel, size: number, pixelsPerMillimetre: number): Box => {
  const em = size * pixelsPerMillimetre;
  const designatorWidth = textWidth(label.part.designator) * em;
  const value = label.withValue ? label.part.value : undefined;
  const halfWidth = Math.max(designatorWidth, textWidth(value ?? '') * valueScale * em) / 2 + 0.11 * em;
  const designatorY = value === undefined ? 0 : (-em * lineHeight * valueScale) / 2;
  const valueY = designatorY + (em * lineHeight * (1 + valueScale)) / 2;
  const top = designatorY - halfLineClearance * em;
  const bottom =
    value === undefined ? designatorY + halfLineClearance * em : valueY + halfLineClearance * valueScale * em;
  // A turned label reads bottom to top: its lines run along the drawing's y axis.
  return label.turned
    ? { left: label.x + top, right: label.x + bottom, top: label.y - halfWidth, bottom: label.y + halfWidth }
    : { left: label.x - halfWidth, right: label.x + halfWidth, top: label.y + top, bottom: label.y + bottom };
};

/**
 * The size one part's label fits inside its outline: designator above value (or designator alone), along the part's
 * longer side, clear of the pin-1 corners, up to {@link largestLabel}.
 *
 * @param part - The part.
 * @param withValue - Whether the value is drawn under the designator.
 * @returns The designator's size, in millimetres.
 */
const fittedSize = (part: PlacedPart, withValue: boolean): number => {
  const along = Math.max(part.width, part.height);
  const across = Math.min(part.width, part.height);
  const value = withValue ? part.value : undefined;
  const lines = value === undefined ? 1 : 1 + valueScale;
  const characters = Math.max(part.designator.length, (value?.length ?? 0) * valueScale, 1);
  // The pin-1 mark fills a corner a quarter of the shorter side deep: the label keeps clear of both ends.
  const clear = along - across / 2;
  return Math.min(
    (0.95 * clear) / (characterAdvance * characters),
    (0.9 * across) / (lineHeight * lines),
    largestLabel,
  );
};

/**
 * The pin-1 marks the converter drew, as boxes in the drawing's pixels after mirroring. Each part's group is placed by
 * `translate(x, y) scale(1, -1)`, its mark's points in the part's frame.
 *
 * @param svg - The themed drawing, before mirroring.
 * @param mirrorWidth - For the bottom side, the drawing's width to mirror about.
 * @returns The marks' boxes.
 */
const pinOneMarks = (svg: string, mirrorWidth?: number): Box[] =>
  [
    ...svg.matchAll(
      /<g transform="translate\(([-\d.e]+), ([-\d.e]+)\) scale\(1, -1\)">(?:(?!<\/g>)[\s\S])*?<polygon\b[^>]*\bclass="assembly-pin1-indicator"[^>]*\bpoints="([^"]*)"/gu,
    ),
  ].flatMap(([, groupX, groupY, points]) => {
    const values = (points ?? '')
      .trim()
      .split(/[\s,]+/u)
      .map(Number);
    const xs = values.filter((_, index) => index % 2 === 0).map((x) => Number(groupX) + x);
    const ys = values.filter((_, index) => index % 2 === 1).map((y) => Number(groupY) - y);
    if (xs.length === 0 || ys.length !== xs.length || [...xs, ...ys].some((value) => !Number.isFinite(value))) {
      return [];
    }
    const [left, right] =
      mirrorWidth === undefined
        ? [Math.min(...xs), Math.max(...xs)]
        : [mirrorWidth - Math.max(...xs), mirrorWidth - Math.min(...xs)];
    return [{ left, right, top: Math.min(...ys), bottom: Math.max(...ys) }];
  });

/**
 * Lays out every part's label on a side.
 *
 * - Each label first fits inside its part, designator above value, as large as fits (up to {@link largestLabel}).
 * - A label fitted below {@link smallestLabel} then grows toward it, centred on its part and free to run past the
 *   outline, only as far as it stays clear of every other label and every pin-1 mark. When designator and value
 *   cannot reach {@link smallestLabel} together but the designator alone grows larger, the designator is drawn alone and
 *   carries the value as data. A label never shrinks below its fitted size.
 * - Labels grow together, {@link growthStep} at a time, so that no label takes the room its neighbours need; within a
 *   step they grow in designator order, each against the others' current boxes. The layout is the same whatever order
 *   the circuit lists its parts in, and no growth makes two labels meet. A label that stops short of
 *   {@link smallestLabel} keeps the largest size at which it stayed clear.
 *
 * @param parts - The side's parts.
 * @param placement - The drawing's scale and, for the bottom side, the drawing's width to mirror about.
 * @param marks - The pin-1 marks' boxes.
 * @returns The labels, in the parts' order.
 */
const layoutLabels = (
  parts: readonly PlacedPart[],
  placement: { scale: Scale; mirrorWidth?: number },
  marks: readonly Box[] = [],
): PartLabel[] => {
  const [a, d, translateX, translateY] = placement.scale;
  const pixelsPerMillimetre = Math.abs(a);
  const labels = parts.map((part): PartLabel => {
    const drawnX = a * part.center.x + translateX;
    return {
      part,
      x: placement.mirrorWidth === undefined ? drawnX : placement.mirrorWidth - drawnX,
      y: d * part.center.y + translateY,
      turned: part.height > part.width,
      withValue: part.value !== undefined,
      size: fittedSize(part, part.value !== undefined),
    };
  });
  const boxes = labels.map((label) => labelBox(label, label.size, pixelsPerMillimetre));
  const clear = (index: number, label: PartLabel, size: number): boolean => {
    const box = labelBox(label, size, pixelsPerMillimetre);
    return (
      boxes.every((other, otherIndex) => otherIndex === index || !overlaps(box, other)) &&
      marks.every((mark) => !overlaps(box, mark))
    );
  };
  // The largest size from `from` up to `to` at which the label stays clear; none when it is not clear at `from`.
  const reach = (index: number, label: PartLabel, [from, to]: readonly [number, number]): number | undefined => {
    if (!clear(index, label, from)) {
      return undefined;
    }
    if (from >= to || clear(index, label, to)) {
      return Math.max(from, to);
    }
    let [low, high] = [from, to];
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      [low, high] = clear(index, label, middle) ? [middle, high] : [low, middle];
    }
    return low;
  };
  const order = labels
    .map((label, index) => ({ designator: label.part.designator, component: label.part.component, index }))
    .sort((p, q) =>
      p.designator === q.designator
        ? Number(p.component > q.component) - Number(p.component < q.component)
        : Number(p.designator > q.designator) - Number(p.designator < q.designator),
    )
    .map(({ index }) => index);
  // Labels grow together, a level at a time, so that no label takes the room its neighbours need to reach the level.
  const settled = new Set<number>();
  const levels = Math.ceil(smallestLabel / growthStep);
  for (let level = 1; level <= levels; level += 1) {
    const target = Math.min(level * growthStep, smallestLabel);
    for (const index of order) {
      const label = labels[index];
      if (label === undefined || settled.has(index) || label.size >= target) {
        continue;
      }
      let next: PartLabel = { ...label, size: reach(index, label, [label.size, target]) ?? label.size };
      if (next.size < target && label.withValue) {
        const alone: PartLabel = { ...label, withValue: false };
        const fitted = fittedSize(label.part, false);
        const size = reach(index, alone, [fitted, Math.max(fitted, target)]);
        if (size !== undefined && size > next.size) {
          next = { ...alone, size };
        }
      }
      if (next.size < target) {
        settled.add(index);
      }
      labels[index] = next;
      boxes[index] = labelBox(next, next.size, pixelsPerMillimetre);
    }
  }
  return labels;
};

/**
 * One part's label as SVG: its designator and, under it, its value, or the value carried on the designator as
 * `data-tau-value` when it is not drawn.
 *
 * @param label - The label.
 * @param pixelsPerMillimetre - The drawing's scale.
 * @returns The label's SVG.
 */
const labelSvg = (label: PartLabel, pixelsPerMillimetre: number): string => {
  const { part, x, y } = label;
  const size = label.size * pixelsPerMillimetre;
  const turn = label.turned ? ` transform="rotate(-90 ${x} ${y})"` : '';
  const attributes = `x="${x}" data-pcb-component-id="${escapeXml(part.component)}"${turn}`;
  const name = escapeXml(part.designator);
  if (!label.withValue || part.value === undefined) {
    const data = part.value === undefined ? '' : ` data-tau-value="${escapeXml(part.value)}"`;
    return `<text class="tau-assembly-designator" ${attributes}${data} y="${y}" font-size="${size}">${name}</text>`;
  }
  const designatorY = y - (size * lineHeight * valueScale) / 2;
  const valueY = designatorY + (size * lineHeight * (1 + valueScale)) / 2;
  return (
    `<text class="tau-assembly-designator" ${attributes} y="${designatorY}" font-size="${size}">${name}</text>` +
    `<text class="tau-assembly-value" ${attributes} y="${valueY}" font-size="${size * valueScale}">${escapeXml(part.value)}</text>`
  );
};

/**
 * Draws the assembly view of a settled circuit that has a board.
 *
 * @param circuitJson - The settled circuit JSON.
 * @param options - The view's options.
 * @returns The assembly SVG, without a `viewBox`.
 */
export const renderAssemblyView = (
  circuitJson: ReadonlyArray<{ type: string }>,
  options: AssemblyViewOptions = {},
): string => {
  const { side = 'top' } = options;
  const elements = circuitJson as readonly Element[];
  const board = elements.find((element) => element.type === 'pcb_board') as
    | { width?: number; height?: number }
    | undefined;
  const width = (board?.width ?? 0) + 2 * drawingMargin;
  const height = (board?.height ?? 0) + 2 * drawingMargin;
  const drawn = convertCircuitJsonToAssemblySvg(sideElements(elements, side) as AnyCircuitElement[], {
    width: drawingWidth,
    height: width > 0 && height > 0 ? Math.round((drawingWidth * height) / width) : drawingWidth,
  });
  const scaled = withPcbScale(drawn, elements);
  const scale = scaleOf(scaled);
  if (scale === undefined) {
    return scaled;
  }
  const colors = assemblyColors(elements, side);
  const cutouts = cutoutsSvg(elements, { scale, colors });
  const themed = scaled
    // The converter does not draw cutouts: they go over the board, under the parts.
    .replace(/<path\b[^>]*\bclass="pcb-board"[^>]*\/>/u, (board) => `${board}${cutouts}`)
    .replace(
      /<style>[\s\S]*?<\/style>/u,
      `<style data-tau-assembly-theme="">${assemblyCss(colors, Math.abs(scale[0]))}</style>`,
    )
    // The converter's page and its frame around the board's bounds: the surround replaces both.
    .replace(
      /<rect fill="#fff" x="0" y="0"/u,
      `<rect class="tau-assembly-surround" fill="${colors.surround}" x="0" y="0"`,
    )
    .replace(/<rect\b[^>]*\bclass="assembly-boundary"[^>]*\/>/u, '')
    // The converter picks the pin-1 corner from the pin's drawn position, then turns the mark by the part's rotation
    // as well, which moves it off the outline of a turned part: keep it at the corner it picked.
    .replaceAll(/(<polygon\b[^>]*\bclass="assembly-pin1-indicator"[^>]*?)\stransform="rotate\([^)]*\)"/gu, '$1')
    // Labels are drawn below, after mirroring, so they read on both sides.
    .replaceAll(/<text\b[^>]*\bclass="assembly-component-label"[^>]*>[\s\S]*?<\/text>/gu, '');
  const sided = side === 'bottom' ? mirrored(themed) : themed;
  const mirrorWidth = side === 'bottom' ? drawingWidth : undefined;
  const labels = layoutLabels(placedParts(elements, side), { scale, mirrorWidth }, pinOneMarks(themed, mirrorWidth))
    .map((label) => labelSvg(label, Math.abs(scale[0])))
    .join('');
  const close = sided.lastIndexOf('</svg>');
  return `${sided.slice(0, close)}<g class="tau-assembly-labels">${labels}</g>${sided.slice(close)}`;
};
