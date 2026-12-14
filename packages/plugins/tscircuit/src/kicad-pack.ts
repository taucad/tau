/**
 * Tau's local KiCad model pack.
 *
 * A versioned set of KiCad footprints (as circuit JSON) and their 3D models (as GLB), built from
 * the official KiCad libraries by `build-kicad-pack.ts`. It lets `kicad:` footprints and common footprinter parts
 * render with real part bodies while the kernel stays offline: a part takes an entry's model when the entry's kind and
 * name agree with the part and its footprint's pads fit the part's ({@link resolvePackModel}). GLBs keep KiCad's
 * native frame (Z-up millimetres, footprint origin), which circuit-json-to-gltf expects.
 *
 * The footprints and models are © KiCad library contributors, CC-BY-SA-4.0 with the KiCad
 * libraries exception (see `licenses/kicad-libraries.md`); boards made with them may use any licence.
 */

import type * as packResolverModule from '#engine/pack-resolver.js';
import type { PackPad, PadFit } from '#engine/pack-resolver.js';
import type { KicadColorName, LensAppearance, MaterialOverride } from '#presentation-materials.js';

/**
 * Bump when entries, tessellation, how their materials present or how parts resolve to them change: it is part of
 * the kernel's cache identity. @public
 */
export const kicadPackVersion = '2026.12.6';

/** The mirror the pack is built from, and where the online parts mode fetches KiCad footprints. @public */
export const kicadFootprintCacheUrl = 'https://kicad-mod-cache.tscircuit.com';

/** The URL scheme the kernel gives pack models in converter input; the fetch guard serves it. */
export const packModelScheme = 'tau-models:';

/**
 * How an entry's model presents beyond KiCad's palette: materials whose KiCad colour does not say what the real
 * part is made of, and which material is an LED's lens.
 *
 * @public
 */
export type KicadPackAppearance = {
  readonly materials?: readonly MaterialOverride[];
  readonly lens?: LensAppearance;
  /** A through-hole resistor body: its colour code, from the resistance, is painted onto this palette material. */
  readonly colorBands?: { readonly body: KicadColorName };
};

/** One footprint in the pack. @public */
export type KicadPackEntry = {
  /** KiCad `Library/Footprint` name, as written after `kicad:` in a `footprint` prop. */
  readonly name: string;
  readonly footprint: URL;
  readonly model: URL;
  /** Per-model material fixes and the LED lens; absent when KiCad's palette says it all. */
  readonly appearance?: KicadPackAppearance;
};

// =============================================================================
// Lookups
// =============================================================================

/** The engine's pack resolver: entry kinds and names, pad reading and the pad fit. */
export type PackResolver = typeof packResolverModule;

/** The loaded pack: its entries and their lookups. @public */
export type KicadPack = {
  readonly entries: readonly KicadPackEntry[];
  /** The entry for a KiCad `Library/Footprint` name. */
  readonly entry: (name: string) => KicadPackEntry | undefined;
  /**
   * The entries a part's kind and name nominate, in catalogue order (`packNominator` in the engine); the pad fit
   * decides among them ({@link resolvePackModel}).
   */
  readonly nominate: (footprinterString: string, ftype?: string) => readonly KicadPackEntry[];
  /** The entry a `tau-models:` URL names. */
  readonly ofModelUrl: (url: string) => KicadPackEntry | undefined;
  /** Reads pads and fits them, loaded with the catalogue. */
  readonly resolver: PackResolver;
};

const indexPack = (entries: readonly KicadPackEntry[], resolver: PackResolver): KicadPack => {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const modelPrefix = `${packModelScheme}kicad/`;
  return {
    entries,
    entry: (name) => byName.get(name),
    nominate: resolver.packNominator(entries),
    ofModelUrl: (url) =>
      url.startsWith(modelPrefix) && url.endsWith('.glb')
        ? byName.get(url.slice(modelPrefix.length, -'.glb'.length))
        : undefined,
    resolver,
  };
};

let loadedPack: KicadPack | undefined;

/** The pack, loading its catalogue from the engine on first use. @public */
export const loadKicadPack = async (): Promise<KicadPack> => {
  if (!loadedPack) {
    const [{ kicadCatalog }, resolver] = await Promise.all([
      import('#engine/kicad-catalog.js'),
      import('#engine/pack-resolver.js'),
    ]);
    loadedPack = indexPack(kicadCatalog, resolver);
  }
  return loadedPack;
};

/** The KiCad footprint name of a kicad-mod-cache model URL, without its extension. */
export const kicadNameOfModelUrl = (url: string): string | undefined => {
  if (!url.startsWith(`${kicadFootprintCacheUrl}/`)) {
    return undefined;
  }
  const path = decodeURIComponent(url.slice(kicadFootprintCacheUrl.length + 1).split('?')[0] ?? '');
  return path.replace(/\.(?:step|stp|wrl)$/iu, '');
};

/** The converter-input URL of an entry's model. */
export const packModelUrl = (entry: Pick<KicadPackEntry, 'name'>): string =>
  `${packModelScheme}kicad/${entry.name}.glb`;

type NodeFs = { readFile: (path: URL) => Promise<Uint8Array<ArrayBuffer>> };

// The pack ships next to the module: bundlers serve it over http(s); Node test and CLI hosts load
// it from `file:`, which `fetch` does not read.
const readAsset = async (url: URL, fetchAsset: typeof globalThis.fetch): Promise<Uint8Array<ArrayBuffer>> => {
  if (url.protocol === 'file:') {
    const fs = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule?.(
      'node:fs/promises',
    ) as NodeFs | undefined;
    if (!fs) {
      throw new TypeError(`Cannot read the KiCad pack asset ${url.href} in this host.`);
    }
    return new Uint8Array(await fs.readFile(url));
  }
  const response = await fetchAsset(url);
  if (!response.ok) {
    throw new TypeError(`KiCad pack asset ${url.href} answered HTTP ${response.status}.`);
  }
  return new Uint8Array(await response.arrayBuffer());
};

/** Segments in a silkscreen circle's path: within 8 µm of the circle at the pack's largest radius (6.1 mm). */
const silkscreenCircleSegments = 64;

type SilkscreenCircle = {
  readonly type: 'pcb_silkscreen_circle';
  readonly pcb_silkscreen_circle_id?: string;
  readonly center: { readonly x: number; readonly y: number };
  readonly radius: number;
  readonly is_filled?: boolean;
};

const elementType = (element: unknown): string | undefined =>
  typeof element === 'object' && element !== null && 'type' in element && typeof element.type === 'string'
    ? element.type
    : undefined;

const silkscreenCirclePath = (circle: SilkscreenCircle): Record<string, unknown> => {
  const { center, radius, is_filled: _filled, pcb_silkscreen_circle_id: id, ...rest } = circle;
  const route = Array.from({ length: silkscreenCircleSegments + 1 }, (_, index) => {
    const angle = (2 * Math.PI * index) / silkscreenCircleSegments;
    return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
  });
  // eslint-disable-next-line @typescript-eslint/naming-convention -- circuit JSON field names are snake_case.
  return { ...rest, type: 'pcb_silkscreen_path', pcb_silkscreen_path_id: id?.replace('circle', 'path'), route };
};

/**
 * A footprint from kicad-mod-cache as Tau inserts it: the reference designator text only, as @tscircuit/eval keeps
 * it, without KiCad's fabrication notes, and each outlined silkscreen circle (an LED or capacitor body, a polarity
 * dot) as a closed silkscreen path, because `@tscircuit/core` copies a footprint's silkscreen paths but not its
 * circles. Used by the pack build.
 *
 * @param elements - The mirror's circuit JSON elements.
 * @returns The elements to insert.
 */
export const packFootprintElements = (elements: readonly unknown[]): unknown[] =>
  elements.flatMap((element): unknown[] => {
    const type = elementType(element);
    if (
      type?.startsWith('pcb_fabrication_note') === true ||
      (type === 'pcb_silkscreen_text' && (element as { text?: unknown }).text !== 'REF**')
    ) {
      return [];
    }
    const circle = element as SilkscreenCircle;
    return type === 'pcb_silkscreen_circle' && circle.is_filled !== true ? [silkscreenCirclePath(circle)] : [element];
  });

/** An entry's footprint circuit JSON. */
export const loadPackFootprint = async (entry: KicadPackEntry, fetchAsset: typeof globalThis.fetch): Promise<unknown> =>
  JSON.parse(new TextDecoder().decode(await readAsset(entry.footprint, fetchAsset)));

/** An entry's GLB model bytes. */
export const loadPackModel = async (
  entry: KicadPackEntry,
  fetchAsset: typeof globalThis.fetch,
): Promise<Uint8Array<ArrayBuffer>> => readAsset(entry.model, fetchAsset);

type PadElement = { type?: unknown; x?: unknown; y?: unknown; points?: unknown };

const padCentres = new WeakMap<KicadPackEntry, Promise<{ x: number; y: number }>>();

/**
 * The centre of an entry's pad bounds in its model frame (KiCad's footprint origin is often pin 1). A footprinter
 * footprint is centred on its pads, so the model's origin moves here to sit on them.
 */
export const loadPackPadCentre = async (
  entry: KicadPackEntry,
  fetchAsset: typeof globalThis.fetch,
): Promise<{ x: number; y: number }> => {
  const cached = padCentres.get(entry);
  if (cached) {
    return cached;
  }
  const centre = (async () => {
    const footprint = await loadPackFootprint(entry, fetchAsset);
    const points = (Array.isArray(footprint) ? (footprint as PadElement[]) : [])
      .filter((element) => element.type === 'pcb_smtpad' || element.type === 'pcb_plated_hole')
      .flatMap((element) =>
        Array.isArray(element.points)
          ? (element.points as Array<{ x: number; y: number }>)
          : typeof element.x === 'number' && typeof element.y === 'number'
            ? [{ x: element.x, y: element.y }]
            : [],
      );
    if (points.length === 0) {
      return { x: 0, y: 0 };
    }
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  })();
  padCentres.set(entry, centre);
  return centre;
};

const packPads = new WeakMap<KicadPackEntry, Promise<PackPad[]>>();

/** An entry's footprint pads, centred (`centredPads`). */
const loadPackPads = async (
  { resolver: { centredPads, padOfElement } }: KicadPack,
  entry: KicadPackEntry,
  fetchAsset: typeof globalThis.fetch,
): Promise<readonly PackPad[]> => {
  const cached = packPads.get(entry);
  if (cached) {
    return cached;
  }
  const pads = (async () => {
    const footprint = await loadPackFootprint(entry, fetchAsset);
    const elements = Array.isArray(footprint) ? (footprint as unknown[]) : [];
    return centredPads(
      elements.flatMap((element) =>
        typeof element === 'object' && element !== null ? (padOfElement(element as Record<string, unknown>) ?? []) : [],
      ),
    );
  })();
  packPads.set(entry, pads);
  return pads;
};

/** A part on the board as the pack resolves it. @public */
export type PackPart = {
  /** `cad_component.footprinter_string`, exactly as core wrote it. */
  readonly footprinterString: string;
  /** `source_component.ftype`. */
  readonly ftype?: string;
  /** The part's pads, centred, in its footprint's frame (before the component's rotation and layer flip). */
  readonly pads: readonly PackPad[];
  /** The pin number of the `source_port` hinted `cathode`; a diode or LED model's pad 1 pairs with it (`padsByRole`). */
  readonly cathodePin?: string;
};

/** The pack model a part resolves to, and the turn about +Z that lands it on the part's pads. @public */
export type PackModel = { readonly entry: KicadPackEntry } & PadFit;

/**
 * The pack model for a part: among the entries its kind and name nominate ({@link KicadPack.nominate}), the one whose
 * pads fit the part's (`padFit`, a diode or LED model by its cathode: `padsByRole`) with the smallest centre error,
 * then the first in catalogue order.
 *
 * @param pack - The loaded pack.
 * @param part - The part's footprint string, ftype, pads and cathode pin.
 * @param fetchAsset - Fetches the pack's bundled footprints.
 * @returns The model and its turn, or `undefined` when no entry fits.
 * @public
 */
export const resolvePackModel = async (
  pack: KicadPack,
  part: PackPart,
  fetchAsset: typeof globalThis.fetch,
): Promise<PackModel | undefined> => {
  const nominated = pack.nominate(part.footprinterString, part.ftype);
  const fits = await Promise.all(
    nominated.map(async (entry) => {
      const { padFit, padsByRole } = pack.resolver;
      const fit = padFit(
        padsByRole(part.pads, entry.name, part.cathodePin),
        await loadPackPads(pack, entry, fetchAsset),
      );
      return fit && { entry, ...fit };
    }),
  );
  let best: PackModel | undefined;
  for (const fit of fits) {
    if (fit && (!best || fit.centreError < best.centreError - 1e-9)) {
      best = fit;
    }
  }
  return best;
};
