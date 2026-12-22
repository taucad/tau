/**
 * The presentation board, built piece by piece so that an edit rebuilds only the pieces it touches.
 *
 * The copper features of a side that lie close enough to shape each other's relief are one **cluster**: its finish, its
 * mask and its share of the mask's underside are built from its own outlines, in its own coordinates, and from nothing
 * else. Beyond a cluster's rim ({@link rimReach}) the mask is level, so what is left of a side is one flat field with a
 * hole for each rim. The laminate, each group of overlapping drills and each run of silkscreen that crosses a cluster
 * are pieces too. A piece is a pure function of its inputs, held under their digest: a full build and an incremental
 * one take the same path and differ only in what they find already built, and pieces that repeat across the board (a
 * grid array's balls, a passive's pads) are built once.
 *
 * Pieces meet exactly. Outlines are whole nanometres from the piece's anchor, itself a whole nanometre of the board, so
 * a vertex two pieces share is the same number in both, and is rounded to the file's single precision only once it is
 * placed.
 */

import type { Document, Material, Node } from '@gltf-transform/core';
import type { CrossSection, ManifoldToplevel, SimplePolygon, Vec2 } from '@tscircuit/manifold-2d';
import earcut from 'earcut';

import type { BoreMouths } from '#engine/bore-wall.js';
import { addBoreWall } from '#engine/bore-wall.js';
import {
  addDrapedLayer,
  addFinish,
  addLevelMask,
  addMaskBevel,
  freeMaskSurface,
  kneeRoundOf,
  maskSurfaceOver,
} from '#engine/board-relief.js';
import { PairMap } from '#engine/planar-index.js';

type Side = 'top' | 'bottom';

/** An outline in whole nanometres, `[x, y, x, y, ...]`: counter-clockwise around material, clockwise around a hole. */
type Outline = readonly number[];
type Origin = readonly [number, number];

const nanometres = (value: number): number => Math.round(value * 1e6);

// =============================================================================
// Outlines
// =============================================================================

/** Sections made on the way to a piece, freed together. */
class Sections {
  readonly #manifold: ManifoldToplevel;
  readonly #owned: CrossSection[] = [];

  public constructor(manifold: ManifoldToplevel) {
    this.#manifold = manifold;
  }

  public own(section: CrossSection): CrossSection {
    this.#owned.push(section);
    return section;
  }

  /** The region some outlines bound. */
  public of(outlines: readonly Outline[]): CrossSection {
    const contours = outlines.map((outline) =>
      Array.from(
        { length: outline.length / 2 },
        (_, index): Vec2 => [outline[index * 2]! / 1e6, outline[index * 2 + 1]! / 1e6],
      ),
    );
    const nothing: SimplePolygon = [
      [0, 0],
      [0, 0],
      [0, 0],
    ];
    return this.own(new this.#manifold.CrossSection(contours.length === 0 ? [nothing] : contours, 'Positive'));
  }

  public union(sections: readonly CrossSection[]): CrossSection {
    return sections.length === 0 ? this.of([]) : this.own(this.#manifold.CrossSection.union([...sections]));
  }

  /** A region's connected pieces. */
  public piecesOf(section: CrossSection): CrossSection[] {
    return section.isEmpty() ? [] : section.decompose().map((piece) => this.own(piece));
  }

  public free(): void {
    for (const section of this.#owned.splice(0)) {
      section.delete();
    }
  }
}

/** Runs a task and frees the sections it made. */
const withSections = async <T>(
  manifold: ManifoldToplevel,
  task: (sections: Sections) => T | Promise<T>,
): Promise<T> => {
  const sections = new Sections(manifold);
  try {
    return await task(sections);
  } finally {
    sections.free();
  }
};

const outlineOf = (contour: SimplePolygon): Outline => {
  const outline: number[] = [];
  for (const [px, py] of contour) {
    const [x, y] = [nanometres(px), nanometres(py)];
    if (x !== outline.at(-2) || y !== outline.at(-1)) {
      outline.push(x, y);
    }
  }
  if (outline.length > 2 && outline[0] === outline.at(-2) && outline[1] === outline.at(-1)) {
    outline.length -= 2;
  }
  return outline;
};

/** A region's outlines; one that rounds to nothing is left out. */
const outlinesOf = (section: CrossSection): Outline[] =>
  section
    .toPolygons()
    .map((contour) => outlineOf(contour))
    .filter((outline) => outline.length >= 6);

/**
 * Outlines as seen from an origin, each from its first vertex in reading order and in the order of those: the same for
 * equal shapes, wherever they lie and however a boolean listed them.
 */
const outlinesFrom = (outlines: readonly Outline[], [ox, oy]: Origin): Outline[] =>
  outlines
    .map((outline): Outline => {
      let first = 0;
      for (let index = 2; index < outline.length; index += 2) {
        const order = outline[index]! - outline[first]! || outline[index + 1]! - outline[first + 1]!;
        first = order < 0 ? index : first;
      }
      return Array.from({ length: outline.length }, (_, index) => {
        const value = outline[(first + index) % outline.length]!;
        return index % 2 === 0 ? value - ox : value - oy;
      });
    })
    .toSorted((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a.length - b.length);

type Bounds = { readonly min: Origin; readonly max: Origin };

const boundsOf = (outlines: readonly Outline[]): Bounds => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const outline of outlines) {
    for (let index = 0; index < outline.length; index += 2) {
      const [x, y] = [outline[index]!, outline[index + 1]!];
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
  }
  return { min: [x0, y0], max: [x1, y1] };
};

const boxOf = ({ min: [x0, y0], max: [x1, y1] }: Bounds, margin: number): Outline => [
  x0 - margin,
  y0 - margin,
  x1 + margin,
  y0 - margin,
  x1 + margin,
  y1 + margin,
  x0 - margin,
  y1 + margin,
];

/** Whether outlines hold a point, by the even-odd rule. */
const holds = (outlines: readonly Outline[], [x, y]: Origin): boolean => {
  let inside = false;
  for (const outline of outlines) {
    for (let index = 0, previous = outline.length - 2; index < outline.length; previous = index, index += 2) {
      const [ax, ay, bx, by] = [outline[index]!, outline[index + 1]!, outline[previous]!, outline[previous + 1]!];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
        inside = !inside;
      }
    }
  }
  return inside;
};

/** A side of a cell of the grid components are found by, nanometres. */
const componentCell = 1e6;

/** A region's connected pieces, found by a point inside them. */
class Components {
  public readonly outlines: ReadonlyArray<readonly Outline[]>;
  public readonly bounds: readonly Bounds[];
  readonly #cells = new Map<string, number[]>();

  public constructor(pieces: readonly CrossSection[]) {
    this.outlines = pieces.map((piece) => outlinesOf(piece));
    this.bounds = this.outlines.map((outlines) => boundsOf(outlines));
    for (const [index, { min, max }] of this.bounds.entries()) {
      for (let ix = Math.floor(min[0] / componentCell); ix <= Math.floor(max[0] / componentCell); ix++) {
        for (let iy = Math.floor(min[1] / componentCell); iy <= Math.floor(max[1] / componentCell); iy++) {
          const key = `${String(ix)},${String(iy)}`;
          this.#cells.set(key, [...(this.#cells.get(key) ?? []), index]);
        }
      }
    }
  }

  public at(point: Origin): number | undefined {
    const [x, y] = point;
    const key = `${String(Math.floor(x / componentCell))},${String(Math.floor(y / componentCell))}`;
    return (this.#cells.get(key) ?? []).find((index) => {
      const { min, max } = this.bounds[index]!;
      return x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && holds(this.outlines[index]!, point);
    });
  }

  /** The outlines of a region that lies inside the components, by component. */
  public share(section: CrossSection): Outline[][] {
    const shares: Outline[][] = this.outlines.map(() => []);
    for (const outline of outlinesOf(section)) {
      const index = this.at([outline[0]!, outline[1]!]);
      if (index === undefined) {
        throw new Error('A board feature lies outside every cluster of its side.');
      }
      shares[index]!.push(outline);
    }
    return shares;
  }
}

/** A point inside a region's piece: the middle of its largest triangle. */
const innerPoint = (piece: CrossSection): Origin => {
  const contours = piece.toPolygons();
  const starts = contours.map((_, index) => contours.slice(0, index).reduce((total, { length }) => total + length, 0));
  // Manifold lists a piece's outer contour first.
  const points = contours.flat();
  const triangles = earcut(points.flat(), starts.slice(1));
  let [best, area]: [Origin, number] = [[0, 0], -1];
  for (let index = 0; index + 2 < triangles.length; index += 3) {
    const [a, b, c] = [points[triangles[index]!]!, points[triangles[index + 1]!]!, points[triangles[index + 2]!]!];
    const size = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (size > area) {
      [best, area] = [[(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3], size];
    }
  }
  return [best[0] * 1e6, best[1] * 1e6];
};

// =============================================================================
// Pieces
// =============================================================================

/** Triangles as a piece keeps them. */
type PieceMesh = {
  /** Two per vertex, nanometres from the piece's anchor: whole where another piece shares the vertex. */
  readonly xy: Float64Array;
  /** The scene's Y, millimetres. */
  readonly heights: Float32Array;
  /** The scene's. */
  readonly normals: Float32Array;
  readonly coordinates?: Float32Array;
  readonly indices: Uint32Array;
};

/** What a piece draws, by surface. */
type Piece = { readonly meshes: Readonly<Record<string, PieceMesh>>; readonly byteLength: number };

/** The bare laminate of one class of opening in a cluster. */
type BareLaminate = {
  /** Square millimetres. */
  readonly area: number;
  /** Millimetres: its whole border for clearances, and what mask or copper borders of a wider opening. */
  readonly border: number;
  /** The outlines of a wider opening's laminate. */
  readonly outlines: readonly Outline[];
};

type ClusterPiece = Piece & {
  readonly rim: readonly Outline[];
  readonly rimPoints: readonly Outline[];
  /** By the class of the opening ({@link openingWidths}). */
  readonly bare: ReadonlyMap<number, BareLaminate>;
};

/** What the board's pieces are built with, which this module leaves to its caller so that it holds no copy of it. */
export type BoardTools = {
  readonly manifold: ManifoldToplevel;
  readonly createDocument: () => Document;
  /** Stores equal vertices once. */
  readonly compact: (document: Document) => void;
  /** The laminate: its walls, its top face and its bottom face, each when it has a material. */
  readonly addLaminate: (
    into: { readonly document: Document; readonly node: Node },
    area: CrossSection,
    laminate: { readonly half: number; readonly walls?: Material; readonly top?: Material; readonly bottom?: Material },
  ) => void;
  readonly unit: <Value extends { readonly byteLength: number }>(
    kind: string,
    inputs: unknown,
    build: () => Promise<Value>,
  ) => Promise<{ readonly key: string; readonly value: Value }>;
  readonly digest: (text: string) => Promise<string>;
  /** Stops the work when the request is cancelled. */
  readonly signal?: AbortSignal | undefined;
};

/** Heights above the core face and widths, millimetres. */
export type BoardHeights = {
  readonly finish: number;
  readonly foot: number;
  readonly knee: number;
  readonly top: number;
  readonly silkscreen: number;
  readonly wall: number;
  readonly mouths: BoreMouths;
};

/**
 * Draws a piece and takes its triangles.
 *
 * @param tools - The board's tools.
 * @param shared - The vertices the piece shares with others, which it takes at their very place.
 * @param draw - Draws the piece, each surface in the material of its name.
 */
const drawn = (
  { createDocument, compact }: BoardTools,
  shared: readonly Outline[],
  draw: (document: Document, node: Node, material: (surface: string) => Material) => void,
): Piece => {
  const document = createDocument();
  const node = document.createNode();
  const materials = new Map<string, Material>();
  draw(document, node, (surface) => {
    const material = materials.get(surface) ?? document.createMaterial(surface);
    materials.set(surface, material);
    return material;
  });
  compact(document);
  const places = new PairMap();
  const points: number[] = [];
  for (const outline of shared) {
    for (let index = 0; index < outline.length; index += 2) {
      places.set(outline[index]!, outline[index + 1]!, points.length / 2);
      points.push(outline[index]!, outline[index + 1]!);
    }
  }
  let byteLength = 0;
  const meshes = Object.fromEntries(
    (node.getMesh()?.listPrimitives() ?? []).map((primitive) => {
      const positions = primitive.getAttribute('POSITION')!.getArray()!;
      const normals = Float32Array.from(primitive.getAttribute('NORMAL')!.getArray()!);
      const texture = primitive.getAttribute('TEXCOORD_0')?.getArray();
      const count = positions.length / 3;
      const xy = new Float64Array(count * 2);
      const heights = new Float32Array(count);
      for (let vertex = 0; vertex < count; vertex++) {
        // The converter's scene (-x, z, y).
        const [x, y] = [-positions[vertex * 3]! * 1e6, positions[vertex * 3 + 2]! * 1e6];
        // Single precision strays by half a step of its size, a boolean by a nanometre.
        const reach = 1 + Math.ceil(Math.max(Math.abs(x), Math.abs(y)) / 16_000_000);
        const near: Origin = [Math.round(x), Math.round(y)];
        let place = nearestPlace(places, near, reach);
        if (place < 0) {
          // Two surfaces that meet inside the piece may round one point to either side: the first settles it.
          place = points.push(x, y) / 2 - 1;
          places.set(...near, place);
        }
        xy[vertex * 2] = points[place * 2]!;
        xy[vertex * 2 + 1] = points[place * 2 + 1]!;
        heights[vertex] = positions[vertex * 3 + 1]!;
      }
      const mesh: PieceMesh = {
        xy,
        heights,
        normals,
        ...(texture ? { coordinates: Float32Array.from(texture) } : {}),
        indices: Uint32Array.from(primitive.getIndices()!.getArray()!),
      };
      byteLength += count * (32 + (texture ? 8 : 0)) + mesh.indices.byteLength;
      return [primitive.getMaterial()!.getName(), mesh];
    }),
  );
  return { meshes, byteLength };
};

const nearestPlace = (places: PairMap, [x, y]: Origin, reach: number): number => {
  const exact = places.get(x, y);
  if (exact >= 0) {
    return exact;
  }
  for (let dx = -reach; dx <= reach; dx++) {
    for (let dy = -reach; dy <= reach; dy++) {
      const near = places.get(x + dx, y + dy);
      if (near >= 0) {
        return near;
      }
    }
  }
  return -1;
};

// =============================================================================
// Clusters
// =============================================================================

/**
 * How far a cluster's own mask reaches beyond its copper and beyond its openings and drills, millimetres: past the
 * mask's fillet beside copper (0.04 mm), and past an opening's wall. The rim is level mask on both sides, so its
 * outline is coarse.
 */
const rimReach = { copper: 0.052, opening: 0.015, tolerance: 0.005 } as const;
/** As {@link rimReach} for telling clusters apart: far enough beyond it that the rims of two clusters never meet. */
const clusterReach = { copper: 0.06, opening: 0.022 } as const;
/** Segments per turn of a rim's round corners. */
const rimSegments = 16;
/** How far beyond a cluster its share of the board's outline is kept, nanometres. */
const outlineMargin = 1e6;

const featureNames = ['copper', 'openings', 'tents', 'drills', 'bores', 'barrels'] as const;
type Features = Readonly<Record<(typeof featureNames)[number], readonly Outline[]>>;

/** Everything a cluster is built from. */
type ClusterInput = Features & {
  readonly side: Side;
  readonly half: number;
  readonly round: number;
  /** The board around the cluster, when the cluster reaches the board's edge. */
  readonly outline: readonly Outline[] | undefined;
};

/** One side's cluster: its features and where they lie. */
type Cluster = {
  readonly anchor: Origin;
  readonly features: Features;
  readonly outline: readonly Outline[] | undefined;
};

const reachOf = (
  sections: Sections,
  { raised, open }: { raised: CrossSection; open: CrossSection },
  reach: { readonly copper: number; readonly opening: number },
): CrossSection =>
  sections.own(
    sections
      .own(raised.offset(reach.copper, 'Round', 2, rimSegments))
      .add(sections.own(open.offset(reach.opening, 'Round', 2, rimSegments))),
  );

/** The regions a cluster's surfaces cover ({@link ClusterInput}). */
const clusterRegions = (sections: Sections, input: Omit<ClusterInput, 'side' | 'half' | 'round'>) => {
  const { own } = { own: (section: CrossSection) => sections.own(section) };
  const all = featureNames.flatMap((name) => input[name]);
  const outline = sections.of(input.outline ?? [boxOf(boundsOf(all), outlineMargin)]);
  const copperUnion = sections.of(input.copper);
  const openings = sections.of(input.openings);
  const board = own(outline.subtract(sections.of(input.bores)));
  // A tented via's mask covers its drill too: a dimple sunk from the mask over its pad.
  const tentUnion = sections.of(input.tents);
  const tents = own(own(tentUnion.intersect(outline)).subtract(openings));
  const copper = own(copperUnion.intersect(board));
  return {
    outline,
    tents,
    copper,
    copperUnion,
    raised: own(copper.add(tents)),
    board,
    openings,
    exposed: own(copper.intersect(openings)),
    barrels: own(sections.of(input.barrels).intersect(board)),
    maskArea: own(own(board.add(tents)).subtract(openings)),
    reach: { raised: own(copperUnion.add(tentUnion)), open: own(openings.add(sections.of(input.drills))) },
  };
};

/**
 * The widest bare laminate, millimetres, of each class of opening that shares one colour: pad and hole clearances,
 * then wider openings. Within a class the laminate's colour changes little with the width; anything wider is a last
 * class.
 */
const openingWidths = [0.15, 0.6, 3] as const;

const perimeterOf = (region: CrossSection): number => {
  let total = 0;
  for (const ring of region.toPolygons()) {
    let [previousX, previousY] = ring.at(-1)!;
    for (const [x, y] of ring) {
      total += Math.hypot(x - previousX, y - previousY);
      [previousX, previousY] = [x, y];
    }
  }
  return total;
};

/**
 * A cluster's laminate under neither mask nor copper, by the class of its openings. A connected bare region's width is
 * twice its area over its perimeter: a pad's clearance, however the pad is shaped. In the wider classes only the
 * perimeter along mask or copper counts, since at the board's edge or a hole nothing covers the laminate. An opening
 * lies within one cluster, so nothing outside the cluster is part of its width.
 */
const bareLaminateOf = (
  sections: Sections,
  { board, openings, exposed }: Pick<ReturnType<typeof clusterRegions>, 'board' | 'openings' | 'exposed'>,
): Map<number, BareLaminate> => {
  const classes = new Map<number, CrossSection[]>();
  const bare = sections.own(sections.own(openings.intersect(board)).subtract(exposed));
  for (const part of sections.piecesOf(bare)) {
    const width = (2 * part.area()) / perimeterOf(part);
    const index = openingWidths.filter((limit) => width > limit).length;
    classes.set(index, [...(classes.get(index) ?? []), part]);
  }
  return new Map(
    [...classes].map(([index, parts]): [number, BareLaminate] => {
      if (index === 0) {
        const total = (measure: (part: CrossSection) => number): number =>
          parts.reduce((sum, part) => sum + measure(part), 0);
        return [index, { area: total((part) => part.area()), border: total(perimeterOf), outlines: [] }];
      }
      const region = sections.union(parts);
      const rest = sections.own(board.subtract(region));
      // What the region shares with the rest of the board is in both perimeters and not in the board's.
      const border = (perimeterOf(region) + perimeterOf(rest) - perimeterOf(board)) / 2;
      return [index, { area: region.area(), border, outlines: outlinesOf(region) }];
    }),
  );
};

/** The name of the surface of a cluster that is the laminate in its openings of one class. */
const openLaminate = (index: number): string => `openLaminate${String(index)}`;

/**
 * The width of all bare laminate of one class, to a hundredth of a millimetre: finer than masks register. Infinite
 * where nothing borders it, and none where there is none.
 */
const widthOf = (bare: readonly BareLaminate[]): number | undefined => {
  const [area, border] = [
    bare.reduce((total, part) => total + part.area, 0),
    bare.reduce((total, part) => total + part.border, 0),
  ];
  if (area <= 0) {
    return undefined;
  }
  return border < 1e-6 ? Number.POSITIVE_INFINITY : Math.round((200 * area) / border) / 100;
};

const contoursIn = (outlines: readonly Outline[]): SimplePolygon[] =>
  outlines.map((outline) =>
    Array.from(
      { length: outline.length / 2 },
      (_, index): Vec2 => [outline[index * 2]! / 1e6, outline[index * 2 + 1]! / 1e6],
    ),
  );

const buildCluster = async (tools: BoardTools, heights: BoardHeights, input: ClusterInput): Promise<ClusterPiece> =>
  withSections(tools.manifold, (sections) => {
    const { side, half } = input;
    const regions = clusterRegions(sections, input);
    const { copperUnion, exposed, barrels, outline, maskArea } = regions;
    const rim = outlinesOf(sections.own(reachOf(sections, regions.reach, rimReach).simplify(rimReach.tolerance)));
    const window = sections.of(rim);
    const rimPoints = input.outline ? outlinesOf(sections.own(window.intersect(outline))) : rim;
    const bare = bareLaminateOf(sections, regions);
    const seams = [...rimPoints, ...input.drills, ...[...bare.values()].flatMap(({ outlines }) => outlines)];
    const piece = drawn(tools, seams, (document, node, material) => {
      // The finish's edge rounds over from the pad's own outline, drills filled, so it stays level up to a drill's
      // wall, where the bore wall's knee continues it, and square where an opening cuts across a trace. It stops at
      // the drill wall with no wall of its own: the knee covers the plating ring.
      addFinish(document, node, exposed, {
        side,
        half,
        top: heights.finish,
        copper: sections.own(copperUnion.intersect(outline)),
        material: material('finish'),
        cut: sections.own(barrels.intersect(exposed)),
      });
      // The mask is conformal: over copper it rises from the core face to the copper's thickness plus its own
      // (thinner there than over laminate, as the liquid drains off a trace), so a trace's sides are mask. Measured
      // from the copper's outline, it fillets up from the laminate mask to its thinnest cover on the copper's knee,
      // above the exposed finish, and rounds over to the ridge top, as liquid photoimageable mask levels around a
      // conductor, so the board catches a highlight along each trace and no part of an exposed stub stands above
      // the mask beside it. No copper is drawn under the mask, so no copper wall can show beside the thinner mask
      // over the laminate. The mask's tone changes on the copper's outline, in one surface with no hidden wall there
      // for the viewer's depth bias to reveal.
      freeMaskSurface(
        addMaskBevel(document, node, sections.own(maskArea.intersect(window)), {
          side,
          half,
          foot: heights.foot,
          knee: heights.knee,
          top: heights.top,
          round: input.round,
          copper: regions.raised,
          material: material('maskOverCopper'),
          laminate: material('mask'),
          underside: material('underside'),
          tents: { region: regions.tents, material: material('maskOverHole') },
          seams: contoursIn(rim),
        }),
      );
      for (const [index, { outlines }] of bare) {
        tools.addLaminate({ document, node }, sections.of(outlines), { half, [side]: material(openLaminate(index)) });
      }
    });
    return { ...piece, rim, rimPoints, bare };
  });

/** Numbers the features of one side by the cluster they belong to. */
const clustersOf = (
  sections: Sections,
  outline: CrossSection,
  features: Readonly<Record<keyof Features, CrossSection>>,
): { clusters: Cluster[]; components: Components } => {
  const raised = sections.own(features.copper.add(features.tents));
  const open = sections.own(features.openings.add(features.drills));
  const reach = reachOf(sections, { raised, open }, clusterReach);
  const components = new Components(sections.piecesOf(reach));
  const shares = featureNames.map((name) => components.share(features[name]));
  // A cluster that reaches the board's edge is cut by it.
  const atEdge = new Set(
    sections
      .piecesOf(sections.own(reach.subtract(sections.own(outline.offset(-0.002, 'Miter')))))
      .map((piece) => components.at(innerPoint(piece))),
  );
  const clusters = components.outlines.map((_, index): Cluster => {
    const own = shares.map((share) => share[index]!);
    const anchor = boundsOf(own.flat()).min;
    const window = sections.of([boxOf(components.bounds[index]!, outlineMargin)]);
    return {
      anchor,
      features: Object.fromEntries(
        featureNames.map((name, at) => [name, outlinesFrom(own[at]!, anchor)]),
      ) as unknown as Features,
      outline: atEdge.has(index)
        ? outlinesFrom(outlinesOf(sections.own(outline.intersect(window))), anchor)
        : undefined,
    };
  });
  return { clusters, components };
};

// =============================================================================
// Bores
// =============================================================================

/** One side of a group of overlapping drills: the regions its mouths are read from, as the group sees them. */
type BoreSideInput = {
  readonly exposed: readonly Outline[];
  readonly tents: readonly Outline[];
  readonly copper: readonly Outline[];
};

/** How far around a drill its mouths are read, millimetres; `apart` is that for telling groups of drills apart. */
const mouthReach = { kept: 0.0005, apart: 0.001 } as const;

const sameOutlines = (a: readonly Outline[], b: readonly Outline[]): boolean =>
  a.length === b.length &&
  a.every((outline, index) => {
    const other = b[index]!;
    return outline.length === other.length && outline.every((value, at) => value === other[at]);
  });

/** One side's regions around each group of drills, reduced so that equal vias have equal ends. */
const mouthsOf = (
  sections: Sections,
  { groups, kept }: { groups: Components; kept: CrossSection },
  { copper, openings, tents }: Readonly<Record<keyof Features, CrossSection>>,
): ((index: number, anchor: Origin) => BoreSideInput) => {
  const near = (section: CrossSection): CrossSection => sections.own(section.intersect(kept));
  const [open, own] = [near(openings), near(copper)];
  const whole = groups.share(kept);
  const [exposed, covered, plated] = [
    sections.own(own.intersect(open)),
    sections.own(near(tents).subtract(open)),
    own,
  ].map((section) => groups.share(section));
  return (index, anchor) => {
    const all = outlinesFrom(whole[index]!, anchor);
    // The same all round, however wide: written as one box.
    const local = (outlines: readonly Outline[]): Outline[] => {
      const placed = outlinesFrom(outlines, anchor);
      return sameOutlines(placed, all) ? [boxOf(boundsOf(all), 1000)] : placed;
    };
    return { exposed: local(exposed![index]!), tents: local(covered![index]!), copper: local(plated![index]!) };
  };
};

type BoreInput = {
  readonly half: number;
  readonly drills: readonly Outline[];
  readonly bores: readonly Outline[];
  readonly barrels: readonly Outline[];
  readonly outline: readonly Outline[] | undefined;
  readonly sides: Readonly<Record<Side, BoreSideInput>>;
};

const buildBore = async (tools: BoardTools, heights: BoardHeights, input: BoreInput): Promise<Piece> =>
  withSections(tools.manifold, (sections) => {
    const outline = sections.of(input.outline ?? [boxOf(boundsOf(input.drills), outlineMargin)]);
    const bores = sections.of(input.bores);
    const barrels = sections.own(sections.of(input.barrels).intersect(sections.own(outline.subtract(bores))));
    // The mask over a hole and the finish around it stop at the bore and the board's edge, as they are drawn.
    const sideOf = ({ exposed, tents, copper }: BoreSideInput) => ({
      exposed: sections.of(exposed),
      tents: sections.own(sections.of(tents).intersect(outline)),
      copper: sections.of(copper),
    });
    return drawn(tools, input.drills, (document, node, material) => {
      const barrel = material('barrel').setOcclusionTexture(document.createTexture());
      addBoreWall(
        document,
        node,
        { barrels, bores, outline, sides: { top: sideOf(input.sides.top), bottom: sideOf(input.sides.bottom) } },
        { half: input.half, wall: heights.wall, mouths: heights.mouths, material: barrel, name: 'barrels' },
      );
    });
  });

// =============================================================================
// The board
// =============================================================================

/** One side's regions as the circuit places them, each a list of overlapping sections (the caller's). */
export type SideSections = {
  readonly copper: readonly CrossSection[];
  readonly openings: readonly CrossSection[];
  readonly silkscreen: readonly CrossSection[];
  readonly tents: readonly CrossSection[];
};

/** A board's regions (the caller's). */
export type BoardSections = {
  readonly outline: CrossSection;
  readonly drills: readonly CrossSection[];
  readonly bores: readonly CrossSection[];
  readonly barrels: readonly CrossSection[];
  readonly sides: Readonly<Record<Side, SideSections>>;
};

/** What a surface of the board is made of; a side's surfaces have that side's material. */
export type BoardSurfaceName =
  | 'core'
  | 'laminateFace'
  | 'barrel'
  | 'finish'
  | 'maskOverCopper'
  | 'mask'
  | 'maskOverHole'
  | 'underside'
  | 'silkscreen';

/** One surface of the board, whole: the pieces that have it, where they lie, in the scene's Y-up millimetres. */
export type BoardSurface = {
  readonly surface: BoardSurfaceName;
  readonly side: Side | undefined;
  /**
   * For the laminate's face, the openings it shows through: their place among its side's classes of opening, 0 for
   * pad and hole clearances, and their width, millimetres, when any laminate is bare in them. Mask or copper hides the
   * rest of the face, which is one with the clearances. The width is no part of {@link key}: it says how the laminate
   * looks and moves no triangle.
   */
  readonly opening?: { readonly order: number; readonly width: number | undefined };
  /** The digest of the pieces it is put together from: equal for equal triangles. */
  readonly key: string;
  readonly positions: Float32Array<ArrayBuffer>;
  readonly normals: Float32Array<ArrayBuffer>;
  readonly coordinates: Float32Array<ArrayBuffer> | undefined;
  readonly indices: Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;
};

type PlacedPiece = { readonly key: string; readonly anchor: Origin; readonly piece: Piece };

/** Puts a surface together from the pieces that have it. */
const surfaceOf = async (
  { digest }: BoardTools,
  {
    surface,
    side,
    opening,
    names = [surface],
  }: Pick<BoardSurface, 'surface' | 'side' | 'opening'> & {
    /** What the pieces call it; its own name when omitted. */
    readonly names?: readonly string[];
  },
  pieces: readonly PlacedPiece[],
): Promise<BoardSurface | undefined> => {
  const parts = pieces.flatMap(({ key, anchor, piece }) =>
    names.flatMap((name) => {
      const mesh = piece.meshes[name];
      return mesh ? [{ key, anchor, mesh }] : [];
    }),
  );
  if (parts.length === 0) {
    return undefined;
  }
  const vertexCount = parts.reduce((total, { mesh }) => total + mesh.heights.length, 0);
  const indexCount = parts.reduce((total, { mesh }) => total + mesh.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const coordinates = surface === 'barrel' ? new Float32Array(vertexCount * 2) : undefined;
  // 16-bit indices when they fit: half the index bytes of a board's relief.
  const indices = vertexCount < 0xff_ff ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let [vertexBase, indexBase] = [0, 0];
  for (const {
    anchor: [ax, ay],
    mesh,
  } of parts) {
    const count = mesh.heights.length;
    for (let vertex = 0; vertex < count; vertex++) {
      const at = (vertexBase + vertex) * 3;
      positions[at] = -(ax + mesh.xy[vertex * 2]!) / 1e6;
      positions[at + 1] = mesh.heights[vertex]!;
      positions[at + 2] = (ay + mesh.xy[vertex * 2 + 1]!) / 1e6;
    }
    normals.set(mesh.normals, vertexBase * 3);
    if (mesh.coordinates) {
      coordinates?.set(mesh.coordinates, vertexBase * 2);
    }
    for (let index = 0; index < mesh.indices.length; index++) {
      indices[indexBase + index] = mesh.indices[index]! + vertexBase;
    }
    vertexBase += count;
    indexBase += mesh.indices.length;
  }
  const key = await digest(JSON.stringify([names, side, parts.map((part) => [part.key, ...part.anchor])]));
  return {
    surface,
    side,
    ...(opening ? { opening } : {}),
    key: `surface/${key}`,
    positions,
    normals,
    coordinates,
    indices,
  };
};

const noAnchor: Origin = [0, 0];

/**
 * How far around the ink the board under it is kept, millimetres: past any relief that reaches the ink, so that what is
 * cut off there does not show in what the ink lies on. `apart` is that for telling runs of ink apart, a little wider.
 */
const inkReach = { kept: 0.2, apart: 0.23 } as const;
const inkSegments = 8;

/** Everything a run of ink is drawn from: its own outlines, the board around it and the features within its reach. */
type InkInput = Omit<ClusterInput, 'outline'> & {
  readonly ink: readonly Outline[];
  readonly outline: readonly Outline[];
};

const buildInk = async (tools: BoardTools, heights: BoardHeights, input: InkInput): Promise<Piece> =>
  withSections(tools.manifold, (sections) => {
    const { side, half, ink } = input;
    const regions = clusterRegions(sections, input);
    const region = sections.own(sections.of(ink).intersect(regions.maskArea));
    return drawn(tools, [], (document, node, material) => {
      const surface = maskSurfaceOver(
        sections.own(regions.maskArea.intersect(reachOf(sections, regions.reach, rimReach))),
        { ...heights, round: input.round, copper: regions.raised, tents: regions.tents },
      );
      try {
        // Silkscreen is ink printed on the cured mask, so it lies on the mask's surface at one ink thickness: up a
        // trace's bevel, along its ridge and into a tented via's dimple, in one piece. It stands on the mask rather
        // than inside the board, so the viewer's slope-scaled depth bias, which pushes the board's faces back at
        // grazing angles, has no buried silk wall to reveal through the mask in front of it.
        addDrapedLayer(document, node, region, {
          surface,
          side,
          half,
          thickness: heights.silkscreen,
          material: material('silkscreen'),
        });
      } finally {
        freeMaskSurface(surface);
      }
    });
  });

/** One side's silkscreen, each run of ink (a label, a part's outline) in a piece of its own. */
const inkPieces = async (
  tools: BoardTools,
  heights: BoardHeights,
  {
    sections,
    silk,
    outline,
    features,
    place,
  }: {
    sections: Sections;
    silk: CrossSection;
    /** The board's. */
    outline: CrossSection;
    features: Readonly<Record<keyof Features, CrossSection>>;
    place: Pick<ClusterInput, 'side' | 'half' | 'round'>;
  },
): Promise<PlacedPiece[]> => {
  if (silk.isEmpty()) {
    return [];
  }
  const apart = sections.own(silk.offset(inkReach.apart, 'Round', 2, inkSegments));
  const kept = sections.own(apart.offset(inkReach.kept - inkReach.apart, 'Miter'));
  const runs = new Components(sections.piecesOf(apart));
  const [ink, outlines, ...shares] = [
    silk,
    sections.own(outline.intersect(kept)),
    ...featureNames.map((name) => sections.own(features[name].intersect(kept))),
  ].map((section) => runs.share(section));
  const pieces: PlacedPiece[] = [];
  for (const [index, own] of ink!.entries()) {
    if (own.length === 0) {
      continue;
    }
    tools.signal?.throwIfAborted();
    const anchor = boundsOf(own).min;
    const input: InkInput = {
      ...place,
      ink: outlinesFrom(own, anchor),
      outline: outlinesFrom(outlines![index]!, anchor),
      ...(Object.fromEntries(
        featureNames.map((name, at) => [name, outlinesFrom(shares[at]![index]!, anchor)]),
      ) as unknown as Features),
    };
    // oxlint-disable-next-line no-await-in-loop -- One engine on one thread; a cancelled request stops between pieces.
    const { key, value } = await tools.unit('silkscreen', input, async () => buildInk(tools, heights, input));
    pieces.push({ key, anchor, piece: value });
  }
  return pieces;
};

/** A piece's outlines, as the board sees them. */
const placed = (outlines: readonly Outline[], [x, y]: Origin): Outline[] => outlinesFrom(outlines, [-x, -y]);

/**
 * The laminate's moulded faces, divided by how wide the openings are that they show through, which is what their colour
 * depends on besides the mask's. The clearances of both sides share one width: they differ by less than the colour
 * shows. A wider opening is a face of its own, which its cluster draws, cut out of the rest of its side. Where no side
 * has one, the two faces are given joined as well as apart, for a file to draw one or the other.
 */
const laminateFaces = async (
  tools: BoardTools,
  {
    half,
    edge,
    drills,
    body,
    clad,
  }: {
    half: number;
    edge: readonly Outline[];
    drills: readonly Outline[];
    /** The whole laminate. */
    body: PlacedPiece;
    clad: ReadonlyArray<{ side: Side; pieces: ReadonlyArray<PlacedPiece & { readonly piece: ClusterPiece }> }>;
  },
): Promise<Array<BoardSurface | undefined>> => {
  const bareIn = (pieces: (typeof clad)[number]['pieces'], index: number): BareLaminate[] =>
    pieces.flatMap(({ piece }) => piece.bare.get(index) ?? []);
  const opening = { order: 0, width: widthOf(clad.flatMap(({ pieces }) => bareIn(pieces, 0))) };
  const surface = 'laminateFace';
  const surfaces: Array<BoardSurface | undefined> = [];
  /* oxlint-disable no-await-in-loop -- One engine on one thread. */
  if (clad.every(({ pieces }) => pieces.every(({ piece }) => [...piece.bare.keys()].every((index) => index === 0)))) {
    surfaces.push(await surfaceOf(tools, { surface, side: undefined, opening, names: ['top', 'bottom'] }, [body]));
  }
  for (const { side, pieces } of clad) {
    const present = openingWidths.map((_, index) => index + 1).filter((index) => bareIn(pieces, index).length > 0);
    for (const [at, index] of present.entries()) {
      const wide = { order: at + 1, width: widthOf(bareIn(pieces, index)) };
      surfaces.push(await surfaceOf(tools, { surface, side, opening: wide, names: [openLaminate(index)] }, pieces));
    }
    let rest = body;
    if (present.length > 0) {
      const open = pieces.flatMap(({ anchor, piece }) =>
        [...piece.bare.values()].flatMap(({ outlines }) => placed(outlines, anchor)),
      );
      const { key, value } = await tools.unit('laminate-face', [side, half, edge, drills, open], async () =>
        withSections(tools.manifold, (own) => {
          const area = own.own(own.of(edge).subtract(own.own(own.of(drills).add(own.of(open)))));
          return drawn(tools, [...edge, ...drills, ...open], (document, node, material) => {
            tools.addLaminate({ document, node }, area, { half, [side]: material(side) });
          });
        }),
      );
      rest = { key, anchor: noAnchor, piece: value };
    }
    surfaces.push(await surfaceOf(tools, { surface, side, opening, names: [side] }, [rest]));
  }
  /* oxlint-enable no-await-in-loop */
  return surfaces;
};

/**
 * Builds a board's surfaces, piece by piece.
 *
 * @param tools - What the pieces are built with and held in.
 * @param board - The board's regions (the caller keeps ownership), its half thickness, the width of the narrowest trace
 *   on each side and the heights of its layers.
 * @returns The surfaces, in the order they are drawn: the laminate, the plating, then each side's finish, mask and ink.
 */
export const boardSurfaces = async (
  tools: BoardTools,
  {
    regions,
    half,
    narrowest,
    heights,
  }: {
    regions: BoardSections;
    half: number;
    narrowest: Readonly<Record<Side, number>>;
    heights: BoardHeights;
  },
): Promise<BoardSurface[]> =>
  withSections(tools.manifold, async (sections) => {
    /* oxlint-disable no-await-in-loop -- One engine on one thread; a cancelled request stops between pieces. */
    const { outline } = regions;
    const edge = outlinesFrom(outlinesOf(outline), noAnchor);
    const holes = {
      drills: sections.union(regions.drills),
      bores: sections.union(regions.bores),
      barrels: sections.union(regions.barrels),
    };
    const drills = outlinesFrom(outlinesOf(holes.drills), noAnchor);
    const laminate = await tools.unit('laminate', [half, edge, drills], async () =>
      withSections(tools.manifold, (own) => {
        const area = own.own(own.of(edge).subtract(own.of(drills)));
        return drawn(tools, [...edge, ...drills], (document, node, material) => {
          tools.addLaminate({ document, node }, area, {
            half,
            walls: material('core'),
            top: material('top'),
            bottom: material('bottom'),
          });
        });
      }),
    );

    const sides = (['top', 'bottom'] as const).map((side) => {
      const own = regions.sides[side];
      const features = {
        copper: sections.union(own.copper),
        openings: sections.union(own.openings),
        tents: sections.union(own.tents),
        ...holes,
      };
      return {
        side,
        round: kneeRoundOf(narrowest[side]),
        silk: sections.union(own.silkscreen),
        features,
        ...clustersOf(sections, outline, features),
      };
    });

    // Only the plating's face into the bore is drawn, from mouth to mouth: its outer face lies against the core's
    // drilled wall and its ends under the pad's finish or mask, where neither can be seen. Where the finish is exposed
    // it rounds over onto the pad through the plating knee; where the mask covers the rim it ends at the core face.
    const bores: PlacedPiece[] = [];
    const groups = new Components(
      sections.piecesOf(sections.own(holes.drills.offset(mouthReach.apart, 'Round', 2, rimSegments))),
    );
    const shares = {
      drills: groups.share(holes.drills),
      bores: groups.share(holes.bores),
      barrels: groups.share(holes.barrels),
    };
    const kept = sections.own(holes.drills.offset(mouthReach.kept, 'Round', 2, rimSegments));
    const [top, bottom] = sides.map(({ features }) => mouthsOf(sections, { groups, kept }, features));
    // The drills the board's edge comes near.
    const atEdge = new Set(
      groups
        .share(sections.own(kept.subtract(outline)))
        .flatMap((outside, index) => (outside.length > 0 ? [index] : [])),
    );
    for (const [index, barrels] of shares.barrels.entries()) {
      if (barrels.length === 0) {
        continue;
      }
      tools.signal?.throwIfAborted();
      const anchor = boundsOf(shares.drills[index]!).min;
      const own = outlinesFrom(shares.drills[index]!, anchor);
      const input: BoreInput = {
        half,
        drills: own,
        bores: outlinesFrom(shares.bores[index]!, anchor),
        barrels: outlinesFrom(barrels, anchor),
        outline: atEdge.has(index) ? outlinesFrom(edge, anchor) : undefined,
        sides: { top: top!(index, anchor), bottom: bottom!(index, anchor) },
      };
      const { key, value } = await tools.unit('bore', input, async () => buildBore(tools, heights, input));
      bores.push({ key, anchor, piece: value });
    }

    const clad: Array<{ side: Side; pieces: Array<PlacedPiece & { readonly piece: ClusterPiece }> }> = [];
    for (const { side, round, clusters } of sides) {
      const place = { side, half, round };
      const pieces: Array<PlacedPiece & { readonly piece: ClusterPiece }> = [];
      for (const { anchor, features, outline: window } of clusters) {
        tools.signal?.throwIfAborted();
        const input: ClusterInput = { ...place, ...features, outline: window };
        const { key, value } = await tools.unit('cluster', input, async () => buildCluster(tools, heights, input));
        pieces.push({ key, anchor, piece: value });
      }
      clad.push({ side, pieces });
    }

    const body = { key: laminate.key, anchor: noAnchor, piece: laminate.value };
    const surfaces: Array<BoardSurface | undefined> = [
      await surfaceOf(tools, { surface: 'core', side: undefined }, [body]),
      ...(await laminateFaces(tools, { half, edge, drills, body, clad })),
      await surfaceOf(tools, { surface: 'barrel', side: undefined }, bores),
    ];

    for (const [index, { side, round, silk, features: all }] of sides.entries()) {
      const place = { side, half, round };
      const { pieces } = clad[index]!;
      tools.signal?.throwIfAborted();
      const field = await tools.unit(
        'field',
        [side, half, edge, pieces.map(({ key, anchor }) => [key, ...anchor])],
        async () =>
          withSections(tools.manifold, (own) => {
            const rims = pieces.flatMap(({ anchor, piece }) => placed(piece.rim, anchor));
            const points = pieces.flatMap(({ anchor, piece }) => placed(piece.rimPoints, anchor));
            const area = own.own(own.of(edge).subtract(own.of(rims)));
            return drawn(tools, [...points, ...edge], (document, node, material) => {
              addLevelMask(document, node, area, {
                side,
                half,
                foot: heights.foot,
                laminate: material('mask'),
                underside: material('underside'),
                seams: contoursIn(rims),
              });
            });
          }),
      );
      const covering = [{ key: field.key, anchor: noAnchor, piece: field.value }, ...pieces];
      for (const surface of ['finish', 'maskOverCopper', 'mask', 'maskOverHole', 'underside'] as const) {
        surfaces.push(await surfaceOf(tools, { surface, side }, covering));
      }
      const ink = await inkPieces(tools, heights, { sections, silk, outline, features: all, place });
      surfaces.push(await surfaceOf(tools, { surface: 'silkscreen', side }, ink));
    }
    /* oxlint-enable no-await-in-loop */
    return surfaces.filter((surface) => surface !== undefined);
  });
