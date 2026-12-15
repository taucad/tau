/**
 * How the KiCad pack resolves a footprinter part: each entry's kind and name, read from its KiCad name, and the pad fit
 * that accepts a model and gives its turn. It lives in the lazily loaded engine with the catalogue and the footprinter
 * core uses, so the toolkit stays small; `#kicad-pack.js` loads it with the catalogue.
 */
import { fp, getFootprintNames, getFootprintSizes } from '#engine/footprinter.js';
import type { KicadPackEntry } from '#kicad-pack.js';

/**
 * The kind of part an entry's model is, from its KiCad library, and the kinds a part on the board accepts. `package`
 * is every part that is not a two-terminal passive, an LED or a diode (ICs, transistors, connectors, crystals).
 *
 * @public
 */
export type KicadPackKind =
  | 'resistor'
  | 'capacitor'
  | 'polarized-capacitor'
  | 'inductor'
  | 'led'
  | 'diode'
  | 'fuse'
  | 'package';

/**
 * The kind of a pack entry, from the KiCad library its name starts with. A capacitor is polarised for `CP_*`
 * footprints and the tantalum library.
 *
 * @public
 */
export const entryKind = (name: string): KicadPackKind => {
  const [library = '', footprint = ''] = name.split('/');
  if (library.startsWith('Capacitor')) {
    return footprint.startsWith('CP_') || library.includes('Tantalum') ? 'polarized-capacitor' : 'capacitor';
  }
  const kinds: ReadonlyArray<readonly [string, KicadPackKind]> = [
    ['Resistor', 'resistor'],
    ['Inductor', 'inductor'],
    ['LED', 'led'],
    ['Diode', 'diode'],
    ['Fuse', 'fuse'],
  ];
  return kinds.find(([prefix]) => library.startsWith(prefix))?.[1] ?? 'package';
};

/**
 * The capacitor kinds a part takes, from what footprinter's parser says of its polarity: polarised, not polarised, or
 * (when the string's function declares neither, as `electrolytic` does) both, and the name and pad fit decide.
 *
 * @param footprint - What the parser read from the part's string.
 * @returns The capacitor kinds the part takes.
 */
const capacitorKinds = (footprint: ParsedFootprint): readonly KicadPackKind[] => {
  if (footprint.polarized === undefined) {
    return ['capacitor', 'polarized-capacitor'];
  }
  return [footprint.polarized ? 'polarized-capacitor' : 'capacitor'];
};

/** The kinds of pack entry a part of this `source_component.ftype` takes. */
const partKinds = (ftype: string | undefined, footprint: ParsedFootprint): readonly KicadPackKind[] => {
  switch (ftype) {
    case 'simple_resistor': {
      return ['resistor'];
    }
    case 'simple_capacitor': {
      return capacitorKinds(footprint);
    }
    case 'simple_inductor': {
      return ['inductor'];
    }
    case 'simple_led': {
      return ['led'];
    }
    case 'simple_diode': {
      return ['diode'];
    }
    case 'simple_fuse': {
      return ['fuse'];
    }
    default: {
      // A chip, connector, crystal or switch takes package and diode models (authors write `sma` on a <chip>), and the
      // family its own string names (`res0603` on a <chip>).
      const named: Partial<Record<string, readonly KicadPackKind[]>> = {
        res: ['resistor'],
        cap: capacitorKinds(footprint),
        led: ['led'],
      };
      return ['package', 'diode', ...(named[footprint.fn] ?? [])];
    }
  }
};

/**
 * A family link: the footprinter functions, and the body-only options, a KiCad family answers to where its name does
 * not say so. Keyed by the KiCad name prefix, never by an authored string.
 *
 * @public
 */
export type FamilyLink = {
  /** KiCad `Library/Footprint` name prefix. */
  readonly prefix: string;
  /** Footprinter function names (`fp.string(value).json().fn`) the family answers to. */
  readonly functions: readonly string[];
  /** Body-only footprinter options (`female`, `rightangle`) the family's model shows. */
  readonly options?: readonly BodyOption[];
};

/** Footprinter options that change the body without moving a pad: a part that sets one needs a model that shows it. */
const bodyOptions = ['female', 'rightangle'] as const;
type BodyOption = (typeof bodyOptions)[number];

/**
 * The KiCad families whose names do not contain the footprinter function they are. Add one when a new pack family's
 * KiCad name does not name its footprinter function; the kind gate and the pad fit still decide every part.
 *
 * @public
 */
export const familyLinks: readonly FamilyLink[] = [
  { prefix: 'Connector_PinHeader_2.54mm/PinHeader_', functions: ['pinrow'] },
  { prefix: 'TerminalBlock_Phoenix/TerminalBlock_Phoenix_MKDS', functions: ['pinrow'] },
  { prefix: 'Crystal/Crystal_HC49-U_Vertical', functions: ['hc49'] },
  { prefix: 'Package_TO_SOT_SMD/TO-252-2', functions: ['dpak'] },
  { prefix: 'Package_TO_SOT_SMD/TO-263-2', functions: ['d2pak'] },
  { prefix: 'Package_TO_SOT_SMD/SOT-23-5', functions: ['sot25'] },
  { prefix: 'Package_TO_SOT_SMD/SOT-23-6', functions: ['sot457'] },
  { prefix: 'Package_QFP/LQFP-', functions: ['tqfp'] },
  { prefix: 'Capacitor_THT/CP_Radial_', functions: ['electrolytic'] },
  { prefix: 'Capacitor_THT/C_Disc_', functions: ['radial'] },
  { prefix: 'LED_SMD/LED_RGB_5050', functions: ['led5050'] },
];

/**
 * What an entry answers to by name: the imperial size code of a sized passive (`R_0603_1608Metric`, `EIA-3216`), else
 * the footprinter functions its name contains (`SOIC-8…` is `soic`, `D_SOD-123` is `sod123`) and its family links.
 *
 * @public
 */
export type EntryNameKey = {
  readonly size?: string;
  readonly functions: readonly string[];
  readonly options: readonly BodyOption[];
};

/**
 * An entry's name key, read from its KiCad name with footprinter's own function names and size table.
 *
 * @param name - KiCad `Library/Footprint` name.
 * @returns The size code or functions the entry answers to.
 * @public
 */
export const entryNameKey = (name: string): EntryNameKey => {
  const footprint = name.split('/')[1] ?? '';
  const sized = /_(\d{4,5})_\d{4,5}Metric/u.exec(footprint)?.[1];
  if (sized) {
    return { size: sized, functions: [], options: [] };
  }
  const metric = /EIA-(\d{4})/u.exec(footprint)?.[1];
  const imperial = getFootprintSizes().find((size) => size.metric === metric)?.imperial;
  if (imperial) {
    return { size: imperial, functions: [], options: [] };
  }
  const functions = new Set<string>();
  // The function is in the first two segments (`D_SOD-123`, `QFN-32-1EP_5x5mm`), spelled with dashes and the pin count.
  const tokens = footprint
    .split('_')
    .slice(0, 2)
    .map((segment) =>
      segment
        .toLowerCase()
        .replace(/-\d+ep$/u, '')
        .replaceAll(/[^a-z\d]/gu, ''),
    );
  for (const known of getFootprintNames()) {
    const spelled = (token: string) => token.startsWith(known) && /^\d*$/u.test(token.slice(known.length));
    if (known.length >= 3 && tokens.some((token) => spelled(token))) {
      functions.add(known);
    }
  }
  const links = familyLinks.filter((link) => name.startsWith(link.prefix));
  return {
    functions: [...functions, ...links.flatMap((link) => link.functions)],
    options: links.flatMap((link) => link.options ?? []),
  };
};

/** What footprinter's parser says a footprint string is. */
type ParsedFootprint = {
  readonly fn: string;
  readonly size?: string;
  /** `true` or `false` when the parser reads the string's polarity, `undefined` when its function declares none. */
  readonly polarized: boolean | undefined;
  readonly options: readonly BodyOption[];
};

/**
 * A footprint's polarity from the parser's own boolean fields. A function that declares neither (`electrolytic`) parses
 * a `_polarized` suffix away, so its polarity is unknown rather than absent.
 *
 * @param json - The parser's reading of the string.
 * @returns `true` polarised, `false` not, `undefined` unknown.
 */
const polarityOf = (json: Record<string, unknown>): boolean | undefined => {
  if (json['polarized'] === true) {
    return true;
  }
  if (json['nonpolarized'] === true || json['polarized'] === false) {
    return false;
  }
  return undefined;
};

const parseFootprint = (value: string): ParsedFootprint | undefined => {
  let parsed: unknown;
  try {
    parsed = fp.string(value).json();
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined;
  }
  const json = parsed as Record<string, unknown>;
  const { fn, imperial } = json;
  if (typeof fn !== 'string') {
    return undefined;
  }
  return {
    fn,
    ...(typeof imperial === 'string' ? { size: imperial } : {}),
    polarized: polarityOf(json),
    options: bodyOptions.filter((option) => json[option] === true),
  };
};

// =============================================================================
// Pad fit
// =============================================================================

/**
 * A copper pad in a footprint's own frame (millimetres): its centre, its copper extent along X and Y, and for a
 * plated hole the smaller hole dimension. @public
 */
export type PackPad = {
  readonly tht: boolean;
  /** Pin number, when the pad has one (footprinter's thermal pad has none). */
  readonly pin?: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly hole?: number;
};

const finite = (...values: unknown[]): number | undefined =>
  values.find((value): value is number => typeof value === 'number' && Number.isFinite(value));

/**
 * A `pcb_smtpad` or `pcb_plated_hole` as a {@link PackPad}: its centre and the copper extent of its own shape, turned
 * by its `ccw_rotation`, both turned back by the frame's rotation.
 *
 * @param element - The circuit JSON element.
 * @param options - `pin`: the pad's pin number, when the caller knows it from the pad's port (else a numeric port
 *   hint); `frameRotation`: degrees counter-clockwise the pad's frame is turned on the board, undone here.
 * @returns The pad, or `undefined` for any other element.
 * @public
 */
export const padOfElement = (
  element: Record<string, unknown>,
  { pin, frameRotation = 0 }: { readonly pin?: string | undefined; readonly frameRotation?: number } = {},
): PackPad | undefined => {
  if (element['type'] !== 'pcb_smtpad' && element['type'] !== 'pcb_plated_hole') {
    return undefined;
  }
  const { x, y, width, height } = padShape(element);
  const back = (-frameRotation * Math.PI) / 180;
  // The pad's copper extent along the frame's axes.
  const own = ((finite(element['ccw_rotation'], element['rect_ccw_rotation']) ?? 0) * Math.PI) / 180 + back;
  const [cos, sin] = [Math.abs(Math.cos(own)), Math.abs(Math.sin(own))];
  const number = pin ?? hintedPin(element['port_hints']);
  const hole = element['type'] === 'pcb_plated_hole' ? holeOf(element) : undefined;
  return {
    tht: element['type'] === 'pcb_plated_hole',
    ...(number === undefined ? {} : { pin: number }),
    x: x * Math.cos(back) - y * Math.sin(back),
    y: x * Math.sin(back) + y * Math.cos(back),
    width: width * cos + height * sin,
    height: width * sin + height * cos,
    ...(hole === undefined ? {} : { hole }),
  };
};

/** A pad's centre and unturned copper size, from its shape's fields or its polygon. */
const padShape = (element: Record<string, unknown>): { x: number; y: number; width: number; height: number } => {
  const points = Array.isArray(element['points'])
    ? (element['points'] as Array<{ x: unknown; y: unknown }>).filter(
        (point): point is { x: number; y: number } => typeof point.x === 'number' && typeof point.y === 'number',
      )
    : [];
  const span = (values: number[]) =>
    values.length > 0
      ? { size: Math.max(...values) - Math.min(...values), mid: (Math.min(...values) + Math.max(...values)) / 2 }
      : { size: 0, mid: 0 };
  const [spanX, spanY] = [span(points.map((point) => point.x)), span(points.map((point) => point.y))];
  const radius = finite(element['radius']);
  const diameter = radius === undefined ? undefined : 2 * radius;
  const { outer_diameter: outer, outer_width: outerWidth, outer_height: outerHeight } = element;
  return {
    x: finite(element['x']) ?? spanX.mid,
    y: finite(element['y']) ?? spanY.mid,
    width: finite(element['width'], outer, outerWidth, element['rect_pad_width'], diameter) ?? spanX.size,
    height: finite(element['height'], outer, outerHeight, element['rect_pad_height'], diameter) ?? spanY.size,
  };
};

/** The pin number among a pad's port hints (`1`, `pin1`). */
const hintedPin = (hints: unknown): string | undefined =>
  (Array.isArray(hints) ? (hints as unknown[]) : [])
    .filter((hint): hint is string => typeof hint === 'string')
    .map((hint) => hint.replace(/^pin/u, ''))
    .find((hint) => /^\d+$/u.test(hint));

/** A plated hole's smaller hole dimension. */
const holeOf = (element: Record<string, unknown>): number | undefined => {
  const hole =
    finite(element['hole_diameter']) ??
    Math.min(finite(element['hole_width']) ?? Infinity, finite(element['hole_height']) ?? Infinity);
  return Number.isFinite(hole) ? hole : undefined;
};

/** A pad turned `quarter` quarter turns counter-clockwise about the frame's origin. */
const quarterTurn = (pad: PackPad, quarter: number): PackPad => {
  switch (quarter) {
    case 1: {
      return { ...pad, x: -pad.y, y: pad.x, width: pad.height, height: pad.width };
    }
    case 2: {
      return { ...pad, x: -pad.x, y: -pad.y };
    }
    case 3: {
      return { ...pad, x: pad.y, y: -pad.x, width: pad.height, height: pad.width };
    }
    default: {
      return pad;
    }
  }
};

/**
 * How a model sits on a part's pads, from the pairs of model and part pads: the turn about +Z and then the offset (mm)
 * that carry each model pad onto its part pad, `part = turn(model) + offset`, and the residual, the largest distance
 * (mm) of a turned and offset model pad's centre from its partner's. The offset is a weighted mean over the pairs
 * (`pairOffset`), so no centre of either footprint enters the placement. @public
 */
export type PadFit = {
  readonly turn: 0 | 90 | 180 | 270;
  readonly offset: { readonly x: number; readonly y: number };
  readonly residual: number;
};

const tolerance = 1e-6;

/**
 * The fit tolerance: whether a paired model pad, turned and offset, is one land with its part pad. SMD centres each
 * within the other's copper on both axes; THT centres within a quarter of the smaller hole. A fit any of whose pairs
 * exceeds it is not used.
 */
const lands = (part: PackPad, model: PackPad): boolean =>
  part.tht
    ? Math.hypot(part.x - model.x, part.y - model.y) <= Math.min(part.hole ?? 1, model.hole ?? 1) / 4 + tolerance
    : Math.abs(part.x - model.x) <= Math.min(part.width, model.width) / 2 + tolerance &&
      Math.abs(part.y - model.y) <= Math.min(part.height, model.height) / 2 + tolerance;

const shifted = (pad: PackPad, { x, y }: { readonly x: number; readonly y: number }): PackPad => ({
  ...pad,
  x: pad.x + x,
  y: pad.y + y,
});

const shiftedPads = (pads: readonly PackPad[], offset: { readonly x: number; readonly y: number }): PackPad[] =>
  pads.map((pad) => shifted(pad, offset));

/** The middle of the bounds of pads' centres: only the first guess of the offset, before any pad is paired. */
const middle = (pads: readonly PackPad[]): { x: number; y: number } => {
  const xs = pads.map((pad) => pad.x);
  const ys = pads.map((pad) => pad.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};

/**
 * Each part pad's partner among the model pads at an offset: the nearest unclaimed model pad of the same mounting and
 * pin number. Numbered part pads claim first, so an unnumbered one only takes a model pad no numbered pad claimed.
 */
const pairPads = (part: readonly PackPad[], model: readonly PackPad[]): number[] | undefined => {
  const order = part
    .map((_, index) => index)
    .sort((a, b) => Number(part[a]!.pin === undefined) - Number(part[b]!.pin === undefined));
  const partners: number[] = [];
  const used = new Set<number>();
  for (const index of order) {
    const pad = part[index]!;
    let partner = -1;
    let distance = Infinity;
    for (const [candidate, other] of model.entries()) {
      if (used.has(candidate) || other.tht !== pad.tht || (pad.pin !== undefined && other.pin !== pad.pin)) {
        continue;
      }
      const d = Math.hypot(pad.x - other.x, pad.y - other.y);
      if (d < distance) {
        distance = d;
        partner = candidate;
      }
    }
    if (partner < 0) {
      return undefined;
    }
    used.add(partner);
    partners[index] = partner;
  }
  return partners;
};

/**
 * The offset the pairs give: on each axis, the mean of the pairs' centre differences weighted by the inverse square of
 * the pair's extent there (the larger pad's copper, or a hole's size). A contact may sit anywhere on its land, so a
 * small land places the model more exactly than a large one: SOT-89's pins 1 and 3 place it, not its tab, which
 * footprinter and KiCad draw differently. Pads of one size give the plain mean.
 */
const pairOffset = (
  part: readonly PackPad[],
  turned: readonly PackPad[],
  partners: readonly number[],
): { x: number; y: number } => {
  const sums = { x: 0, y: 0, wx: 0, wy: 0 };
  for (const [index, pad] of part.entries()) {
    const other = turned[partners[index]!]!;
    const hole = pad.tht ? Math.max(pad.hole ?? 1, other.hole ?? 1) : undefined;
    const wx = 1 / (hole ?? Math.max(pad.width, other.width, tolerance)) ** 2;
    const wy = 1 / (hole ?? Math.max(pad.height, other.height, tolerance)) ** 2;
    sums.x += wx * (pad.x - other.x);
    sums.y += wy * (pad.y - other.y);
    sums.wx += wx;
    sums.wy += wy;
  }
  return { x: sums.x / sums.wx, y: sums.y / sums.wy };
};

/** Pairings settle in a step or two; this bounds the search if they alternate. */
const maxPairings = 4;

/**
 * The fit of turned model pads to part pads: pair them (from the bounds' middles first), take the offset the pairs give
 * ({@link pairOffset}), and pair again at that offset until the pairs hold.
 */
const fitTurned = (
  part: readonly PackPad[],
  turned: readonly PackPad[],
): { offset: { x: number; y: number }; residual: number } | undefined => {
  const [a, b] = [middle(part), middle(turned)];
  let offset = { x: a.x - b.x, y: a.y - b.y };
  let partners: readonly number[] | undefined;
  for (let step = 0; step < maxPairings; step++) {
    const next = pairPads(part, shiftedPads(turned, offset));
    if (!next || next.join(',') === partners?.join(',')) {
      break;
    }
    partners = next;
    offset = pairOffset(part, turned, partners);
  }
  if (!partners) {
    return undefined;
  }
  let residual = 0;
  for (const [index, pad] of part.entries()) {
    const other = shifted(turned[partners[index]!]!, offset);
    if (!lands(pad, other)) {
      return undefined;
    }
    residual = Math.max(residual, Math.hypot(pad.x - other.x, pad.y - other.y));
  }
  return { offset, residual };
};

/**
 * Whether a model's footprint pads sit on a part's pads, at which quarter turn and offset. Every part pad pairs with a
 * model pad of the same pin number and mounting (a part pad without a pin number with the nearest model pad left over),
 * and the pairs give the offset; each pair, turned and offset, must be one land ({@link lands}). Model pads with no
 * partner (an exposed pad, mounting pads) are allowed. Neither set of pads needs centring: the offset is fitted.
 *
 * @param part - The part's pads in its footprint's frame.
 * @param model - The entry's footprint pads in the model's frame.
 * @returns The turn with the smallest residual and its offset, or `undefined` when no turn fits.
 * @public
 */
export const padFit = (part: readonly PackPad[], model: readonly PackPad[]): PadFit | undefined => {
  if (part.length === 0 || model.length === 0) {
    return undefined;
  }
  let best: PadFit | undefined;
  for (const quarter of [0, 1, 2, 3] as const) {
    const fit = fitTurned(
      part,
      model.map((pad) => quarterTurn(pad, quarter)),
    );
    if (fit && (!best || fit.residual < best.residual - 1e-9)) {
      best = { turn: (quarter * 90) as PadFit['turn'], ...fit };
    }
  }
  return best;
};

/**
 * The point of a model's frame that a fit puts at the part's footprint origin: the inverse of `turn` then `offset`
 * applied to the origin, so `turn(origin) + offset` is zero.
 *
 * @param fit - The pad fit.
 * @returns The model-frame point, in millimetres.
 * @public
 */
export const fitOrigin = ({ turn, offset }: Pick<PadFit, 'turn' | 'offset'>): { x: number; y: number } => {
  const { x, y } = quarterTurn({ tht: false, x: -offset.x, y: -offset.y, width: 0, height: 0 }, (4 - turn / 90) % 4);
  // Normalise -0 so equal origins compare equal.
  return { x: x + 0, y: y + 0 };
};

/**
 * The pin number KiCad gives a diode's or an LED's cathode: its models carry the cathode band, or the cathode marking,
 * at pad 1. @public
 */
export const kicadCathodePin = '1';

/**
 * A part's pads numbered as an entry's model numbers them. For a diode or LED entry, when the part names its cathode
 * pin (the `source_port` hinted `cathode`), the cathode pad takes {@link kicadCathodePin} and the pad that was
 * numbered so takes the cathode's number, so the model's band sits on the pad the netlist wires as cathode. KiCad's
 * cathode-at-pad-1 rule is a two-terminal one, so a part with more pads (an RGB LED) pairs by number, as does any other
 * entry or a part without a cathode.
 *
 * @param pads - The part's pads.
 * @param entryName - The entry's KiCad `Library/Footprint` name.
 * @param cathodePin - The pin number of the part's cathode, when a port says which.
 * @returns The pads to fit the entry's model to.
 * @public
 */
export const padsByRole = (
  pads: readonly PackPad[],
  entryName: string,
  cathodePin: string | undefined,
): readonly PackPad[] => {
  const kind = entryKind(entryName);
  if (cathodePin === undefined || pads.length !== 2 || (kind !== 'diode' && kind !== 'led')) {
    return pads;
  }
  const swap: Partial<Record<string, string>> = { [cathodePin]: kicadCathodePin, [kicadCathodePin]: cathodePin };
  return pads.map((pad) => {
    const pin = pad.pin === undefined ? undefined : swap[pad.pin];
    return pin === undefined ? pad : { ...pad, pin };
  });
};

// =============================================================================
// Nomination
// =============================================================================

/**
 * The entries a part's kind and name nominate, in catalogue order: those of a kind its `source_component.ftype` takes
 * whose name key answers to what footprinter's parser reads from its string. Empty for a string footprinter cannot
 * parse, or one setting a body-only option no nominated family shows. The pad fit decides among them.
 *
 * @param entries - Every entry of the pack, in catalogue order.
 * @returns The lookup from a footprint string and ftype to the nominated entries.
 * @public
 */
export const packNominator = (
  entries: readonly KicadPackEntry[],
): ((footprinterString: string, ftype?: string) => readonly KicadPackEntry[]) => {
  const identities = new Map(
    entries.map((entry) => [entry, { kind: entryKind(entry.name), key: entryNameKey(entry.name) }]),
  );
  return (footprinterString, ftype) => {
    const parsed = parseFootprint(footprinterString);
    if (!parsed) {
      return [];
    }
    const kinds = partKinds(ftype, parsed);
    return entries.filter((entry) => {
      const identity = identities.get(entry);
      if (!identity) {
        return false;
      }
      const { kind, key } = identity;
      const named = parsed.size === undefined ? key.functions.includes(parsed.fn) : key.size === parsed.size;
      return named && kinds.includes(kind) && parsed.options.every((option) => key.options.includes(option));
    });
  };
};
