/**
 * The silkscreen stroke font: its glyphs with their curves refined, and text laid out as tscircuit's Gerber exporter
 * plots it, so the PCB view, the 3D board and the fabricated board show the same letters at the same size.
 *
 * `@tscircuit/alphabet` draws each glyph as a dozen or so straight segments, so at board scale a bowl or an arch reads
 * as a polygon. Each glyph's strokes are chained at the points where exactly two segments meet, and every run of
 * gentle turns (under {@link cornerTurn}) is redrawn as a centripetal Catmull-Rom spline through the font's own points,
 * {@link curveSteps} segments per original one. A sharper turn or a junction stays a corner and a straight run stays
 * one segment, so stems, joins and ends keep the font's shape.
 *
 * Layout follows `circuit-json-to-gerber`'s `renderVectorText`: glyphs scaled by {@link glyphScale} of the font size,
 * each character advancing by the font's advance ratio (a character the font lacks still advances, drawing nothing),
 * the stroke `strokeWidthRatio` of the font size, and the anchor aligned against that advance box. Lines of a
 * multi-line text step down by the font size, as circuit-to-svg's PCB view steps them.
 */

import {
  glyphAdvanceRatio,
  glyphWidthRatio,
  letterSpacingRatio,
  lineAlphabet,
  spaceWidthRatio,
  strokeWidthRatio,
} from '#engine/alphabet.js';

/** A stroke segment in the font's units, as `@tscircuit/alphabet` gives it. */
export type GlyphSegment = {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
};

type Point = readonly [number, number];

/** A turn sharper than this, between two segments that meet, is a corner rather than part of a curve. */
const cornerTurn = (50 * Math.PI) / 180;

/** Spline segments drawn for each font segment that touches a curve. */
const curveSteps = 4;

const pointKey = ([x, y]: Point): string => `${x.toFixed(5)},${y.toFixed(5)}`;

const turnAt = (before: Point, at: Point, after: Point): number => {
  const u = [at[0] - before[0], at[1] - before[1]] as const;
  const v = [after[0] - at[0], after[1] - at[1]] as const;
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
};

/** Chains of points joined end to end, broken where other than two segments meet; a loop repeats its first point. */
const chainsOf = (segments: readonly GlyphSegment[]): Point[][] => {
  const points = new Map<string, Point>();
  const links = new Map<string, Set<string>>();
  for (const { x1, y1, x2, y2 } of segments) {
    const [a, b]: [Point, Point] = [
      [x1, y1],
      [x2, y2],
    ];
    const [ka, kb] = [pointKey(a), pointKey(b)];
    if (ka === kb) {
      continue;
    }
    points.set(ka, a);
    points.set(kb, b);
    links.set(ka, (links.get(ka) ?? new Set()).add(kb));
    links.set(kb, (links.get(kb) ?? new Set()).add(ka));
  }
  const walked = new Set<string>();
  const edge = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const walk = (start: string, next: string): Point[] => {
    const chain = [points.get(start)!];
    let [previous, current] = [start, next];
    walked.add(edge(previous, current));
    for (;;) {
      chain.push(points.get(current)!);
      const onward = links.get(current)!;
      if (onward.size !== 2 || current === start) {
        return chain;
      }
      let following = previous;
      for (const key of onward) {
        if (key !== previous) {
          following = key;
        }
      }
      if (walked.has(edge(current, following))) {
        return chain;
      }
      walked.add(edge(current, following));
      [previous, current] = [current, following];
    }
  };
  const chains: Point[][] = [];
  // Open chains first, from their ends and junctions, then whatever is left: closed loops.
  for (const pass of [true, false]) {
    for (const [key, onward] of links) {
      if (pass && onward.size === 2) {
        continue;
      }
      for (const next of onward) {
        if (!walked.has(edge(key, next))) {
          chains.push(walk(key, next));
        }
      }
    }
  }
  return chains;
};

/** A point on the centripetal Catmull-Rom spline from `p1` to `p2`, at `t` in [0, 1] (Barry and Goldman's pyramid). */
const splinePoint = ([p0, p1, p2, p3]: readonly [Point, Point, Point, Point], t: number): Point => {
  const knot = (a: Point, b: Point): number => Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]) ** 0.5, 1e-9);
  const t1 = knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const at = t1 + (t2 - t1) * t;
  const lerp = (a: Point, b: Point, [ta, tb]: readonly [number, number]): Point => {
    const w = (at - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const a1 = lerp(p0, p1, [0, t1]);
  const a2 = lerp(p1, p2, [t1, t2]);
  const a3 = lerp(p2, p3, [t2, t3]);
  const b1 = lerp(a1, a2, [0, t2]);
  const b2 = lerp(a2, a3, [t1, t3]);
  return lerp(b1, b2, [t1, t2]);
};

const refineChain = (chain: readonly Point[]): GlyphSegment[] => {
  const closed = chain.length > 3 && pointKey(chain[0]!) === pointKey(chain.at(-1)!);
  const count = chain.length - 1;
  // The neighbour before and after a point, wrapping round a loop; undefined at an open chain's ends.
  const before = (index: number): Point | undefined =>
    index > 0 ? chain[index - 1] : closed ? chain[count - 1] : undefined;
  const after = (index: number): Point | undefined =>
    index < count ? chain[index + 1] : closed ? chain[1] : undefined;
  const smooth = (index: number): boolean => {
    const [b, a] = [before(index), after(index)];
    return b !== undefined && a !== undefined && turnAt(b, chain[index]!, a) < cornerTurn;
  };
  const segments: GlyphSegment[] = [];
  for (let index = 0; index < count; index++) {
    const [p1, p2] = [chain[index]!, chain[index + 1]!];
    if (!smooth(index) && !smooth(index + 1)) {
      segments.push({ x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1] });
      continue;
    }
    // At a corner or an end the spline leaves along the segment itself: its phantom neighbour is the reflection.
    const p0 = smooth(index) ? before(index)! : ([2 * p1[0] - p2[0], 2 * p1[1] - p2[1]] as const);
    const p3 = smooth(index + 1) ? after(index + 1)! : ([2 * p2[0] - p1[0], 2 * p2[1] - p1[1]] as const);
    let previous = p1;
    for (let step = 1; step <= curveSteps; step++) {
      const point = step === curveSteps ? p2 : splinePoint([p0, p1, p2, p3], step / curveSteps);
      segments.push({
        x1: previous[0],
        y1: previous[1],
        x2: point[0],
        y2: point[1],
      });
      previous = point;
    }
  }
  return segments;
};

const refined = new Map<string, readonly GlyphSegment[]>();

/**
 * The refined stroke segments of `char`, falling back to its upper case; none for a character the font lacks.
 *
 * @param char - One character.
 * @returns Stroke segments in the font's units.
 */
export const glyphSegments = (char: string): readonly GlyphSegment[] => {
  const cached = refined.get(char);
  if (cached) {
    return cached;
  }
  const source = lineAlphabet[char] ?? lineAlphabet[char.toUpperCase()] ?? [];
  const segments = chainsOf(source).flatMap((chain) => refineChain(chain));
  refined.set(char, segments);
  return segments;
};

/** Glyph units per unit of font size, as the Gerber exporter scales them (its `CAP_HEIGHT_SCALE`). */
const glyphScale = 0.7;

/** Stroke text in millimetres about its anchor, before rotation and mirroring, with Y up. */
export type StrokeText = {
  readonly segments: ReadonlyArray<readonly [Point, Point]>;
  readonly strokeWidth: number;
};

const advanceOf = (char: string, fontSize: number): number =>
  fontSize * (char === ' ' ? spaceWidthRatio : (glyphAdvanceRatio[char] ?? glyphWidthRatio));

/** `anchor_alignment`, or the alignment its older `anchor_side` implies. */
export const alignmentOf = (element: Readonly<Record<string, unknown>>): string => {
  if (typeof element['anchor_alignment'] === 'string') {
    return element['anchor_alignment'];
  }
  const side = element['anchor_side'];
  return side === 'top'
    ? 'top_center'
    : side === 'bottom'
      ? 'bottom_center'
      : side === 'left'
        ? 'center_left'
        : side === 'right'
          ? 'center_right'
          : 'center';
};

/**
 * Lays out `text` as the Gerber exporter plots silkscreen text: stroke segments about the anchor, unrotated and
 * unmirrored, Y up, in the units of `fontSize`.
 *
 * @param text - The text; `\n` starts a new line.
 * @param fontSize - `font_size` of the text element.
 * @param alignment - Which point of the text's advance box sits on the anchor, as `anchor_alignment`.
 * @returns The segments and the stroke width.
 */
export const layoutStrokeText = (text: string, fontSize: number, alignment = 'center'): StrokeText => {
  const lines = text.split('\n');
  const scale = glyphScale * fontSize;
  const spacing = letterSpacingRatio * fontSize;
  const height = scale + (lines.length - 1) * fontSize;
  const bottom = alignment.startsWith('top') ? -height : alignment.startsWith('bottom') ? 0 : -height / 2;
  const segments: Array<readonly [Point, Point]> = [];
  for (const [index, line] of lines.entries()) {
    const chars = [...line];
    const width =
      chars.reduce((total, char) => total + advanceOf(char, fontSize), 0) + Math.max(0, chars.length - 1) * spacing;
    let cursor = alignment.endsWith('left') ? 0 : alignment.endsWith('right') ? -width : -width / 2;
    const baseline = bottom + (lines.length - 1 - index) * fontSize;
    for (const char of chars) {
      if (char !== ' ') {
        for (const { x1, y1, x2, y2 } of glyphSegments(char)) {
          segments.push([
            [cursor + x1 * scale, baseline + y1 * scale],
            [cursor + x2 * scale, baseline + y2 * scale],
          ]);
        }
      }
      cursor += advanceOf(char, fontSize) + spacing;
    }
  }
  return { segments, strokeWidth: strokeWidthRatio * fontSize };
};

const svgNumber = (value: number): string => String(Math.round(value * 1000) / 1000);

const pathData = (segments: StrokeText['segments']): string => {
  let data = '';
  let last: Point | undefined;
  for (const [a, b] of segments) {
    if (!last || last[0] !== a[0] || last[1] !== a[1]) {
      data += `M${svgNumber(a[0])} ${svgNumber(a[1])}`;
    }
    data += `L${svgNumber(b[0])} ${svgNumber(b[1])}`;
    last = b;
  }
  return data;
};

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1];

const entities: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const unescapeXml = (text: string): string =>
  text.replaceAll(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (match, name: string) =>
    name.startsWith('#x') || name.startsWith('#X')
      ? String.fromCodePoint(Number.parseInt(name.slice(2), 16))
      : name.startsWith('#')
        ? String.fromCodePoint(Number(name.slice(1)))
        : (entities[name] ?? match),
  );

/** The `anchor_alignment` circuit-to-svg wrote as `text-anchor` and `dominant-baseline`. */
const alignmentFromSvg = (tag: string): string => {
  const baseline = attribute(tag, 'dominant-baseline');
  const anchor = attribute(tag, 'text-anchor');
  const vertical = baseline === 'text-before-edge' ? 'top' : baseline === 'text-after-edge' ? 'bottom' : 'center';
  const horizontal = anchor === 'start' ? 'left' : anchor === 'end' ? 'right' : 'center';
  return vertical === 'center' && horizontal === 'center' ? 'center' : `${vertical}_${horizontal}`;
};

/** The lines of a `<text>` element: one per `<tspan>`, else its content. */
const linesOf = (body: string): string => {
  const spans = [...body.matchAll(/<tspan\b[^>]*>([\s\S]*?)<\/tspan>/gu)].map((match) => match[1] ?? '');
  return unescapeXml((spans.length > 0 ? spans : [body]).join('\n'));
};

/**
 * Redraws the stroke-font `<text>` that circuit-to-svg writes (silkscreen and fabrication notes, set in its
 * `TscircuitAlphabet` web font) as stroked paths from {@link layoutStrokeText}, so the PCB view shows the letters the
 * 3D board and the Gerber exporter draw instead of a web font, which a shadow-rooted viewer does not load. Each path
 * keeps the element's placement transform (anchor, rotation, mirroring), colour, class and data attributes; its size
 * comes from the SVG's declared `data-real-to-screen-transform`; and it opts out of the viewer's non-scaling strokes,
 * so its line width is the printed width at every zoom. The embedded font goes once no text uses it. An SVG without
 * a declared scale is returned as it is.
 *
 * @param svg - The PCB SVG, after `withPcbScale`.
 * @returns The SVG with its stroke-font text as paths.
 */
export const strokeAlphabetText = (svg: string): string => {
  const rootTag = svg.slice(0, svg.indexOf('>'));
  const pixelsPerMillimetre = Number(/data-real-to-screen-transform="matrix\(\s*([^\s,)]+)/u.exec(rootTag)?.[1]);
  if (!(pixelsPerMillimetre > 0)) {
    return svg;
  }
  const stroked = svg.replaceAll(
    /<text\b[^>]*font-family="TscircuitAlphabet"[^>]*>([\s\S]*?)<\/text>/gu,
    (match, body: string) => {
      const tag = match.slice(0, match.indexOf('>'));
      const fontSize = Number(attribute(tag, 'font-size')) / pixelsPerMillimetre;
      if (!(fontSize > 0)) {
        return match;
      }
      const { segments, strokeWidth } = layoutStrokeText(linesOf(body), fontSize, alignmentFromSvg(tag));
      if (segments.length === 0) {
        return '';
      }
      const scale = svgNumber(pixelsPerMillimetre);
      const kept = ['class', 'data-type', 'data-pcb-silkscreen-text-id', 'data-pcb-layer']
        .map((name) => [name, attribute(tag, name)] as const)
        .filter((entry): entry is readonly [string, string] => entry[1] !== undefined)
        .map(([name, value]) => ` ${name}="${value}"`)
        .join('');
      return (
        `<path d="${pathData(segments)}" transform="${attribute(tag, 'transform') ?? ''} scale(${scale} -${scale})"` +
        ` fill="none" stroke="${attribute(tag, 'fill') ?? 'white'}" stroke-width="${svgNumber(strokeWidth)}"` +
        ` stroke-linecap="round" stroke-linejoin="round" vector-effect="none"${kept}/>`
      );
    },
  );
  // With no text left in it, the embedded web font (about 28 kB) is dead weight.
  return stroked.includes('font-family="TscircuitAlphabet"')
    ? stroked
    : stroked.replace(/<style\b[^>]*data-tscircuit-alphabet-font[^>]*>[\s\S]*?<\/style>/u, '');
};
