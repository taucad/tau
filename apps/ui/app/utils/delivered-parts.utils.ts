/**
 * What a `send_files` card makes of a hand-over (chat file delivery blueprint, "Parts", D15 and D18): which delivered
 * files are pictures, which are one part in several formats, how views stand over their parts, and the names a saved
 * file takes. Pure functions of the call's input and receipt; the card and the chat's carousel both read them.
 */

/** How the card shows a delivered file: a picture, a model the viewer opens, or a file to download. */
export type DeliveryDisplayKind = 'image' | 'model' | 'file';

/** What the grouping needs of a delivered file: its receipt path and name, and the part it says it belongs to. */
export type DeliveryEntry = Readonly<{ path: string; name: string; source?: string }>;

/** One thing delivered in one or more formats, in the order the agent sent them; companions follow their model. */
export type DeliveredPart<File extends DeliveryEntry> = Readonly<{
  /** The first file's path: unique within a call. */
  key: string;
  /** The files' shared name without its format, such as `card-holder`. */
  name: string;
  /** The first `source` any of its files names. */
  source?: string;
  files: readonly File[];
}>;

/** A part's views over its rows: one block of the card (D15). */
export type DeliverySection<Row, View> = Readonly<{ source?: string; views: readonly View[]; rows: readonly Row[] }>;

const artifactRoot = '.tau/artifacts/';
/** A two-part format: a sliced print plate is one format, not a 3MF. */
const compoundFormat = '.gcode.3mf';

/**
 * A file's format: its extension in lower case, with `gcode.3mf` one format.
 *
 * @param name - A file name.
 * @returns For example `stl`, `gcode.3mf`, or `''` for a name with no extension.
 */
export const deliveryFormatOf = (name: string): string => {
  const lower = name.toLowerCase();
  if (lower.endsWith(compoundFormat)) {
    return compoundFormat.slice(1);
  }
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? lower.slice(dot + 1) : '';
};

/**
 * A format as its control says it: the extension in capitals.
 *
 * @param name - A file name.
 * @returns For example `STL`, or `File` for a name with no extension.
 */
export const deliveryFormatWords = (name: string): string => deliveryFormatOf(name).toUpperCase() || 'File';

/**
 * A file's name without its format: what the formats of one part share.
 *
 * @param name - A file name.
 * @returns For example `card-holder` for `card-holder.step`.
 */
export const deliveryStemOf = (name: string): string => {
  const format = deliveryFormatOf(name);
  return format === '' ? name : name.slice(0, name.length - format.length - 1);
};

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/**
 * The source key of an export's artifact path, as `export_model` writes it: `.tau/artifacts/<call>__<source,
 * slugged>[~<variant>]-<format>/<name>`, the variant naming the parameter overrides it was made with. It is `artifactSourceKey` beside `writeArtifactSet` in `@taucad/chat/rpc`, which the
 * transcript cannot import (the RPC handler stack loads on demand); a parity test holds the two equal.
 *
 * @param artifactPath - A project-relative path.
 * @returns The key, or undefined for a path that is not an export's artifact.
 */
export const deliveryArtifactSourceKey = (artifactPath: string): string | undefined => {
  const segments = artifactPath.split('/');
  if (segments.length !== 4 || segments[0] !== '.tau' || segments[1] !== 'artifacts') {
    return undefined;
  }
  const directory = segments[2]!;
  const callEnd = directory.indexOf('__');
  if (callEnd <= 0) {
    return undefined;
  }
  const afterCall = directory.slice(callEnd + 2);
  const sourceDot = afterCall.lastIndexOf('.');
  const formatAt = sourceDot === -1 ? afterCall.lastIndexOf('-') : afterCall.indexOf('-', sourceDot);
  return formatAt <= 0 ? undefined : afterCall.slice(0, formatAt);
};

/**
 * Where a file stands: its project folder, or for an export the source and variant its folder names, so two exports
 * of one source and variant share a place, and exports of two sources or two variants never do.
 *
 * @param path - A delivered file's path.
 * @returns The place.
 */
export const deliveryPlaceOf = (path: string): string => {
  const key = deliveryArtifactSourceKey(path);
  return key === undefined ? folderOf(path) : `${artifactRoot}${key}`;
};

/**
 * The card's pictures and parts, from the call's files alone (D18).
 *
 * A file an export wrote beside its model (an MTL, a texture, a glTF's buffer: the same artifact folder) is a format of
 * that model's part and never a picture. Any other image is a picture. The rest join into parts by place and name:
 * files of one name in one place are one part, unless their sources differ or two of them have one format. A wrong join
 * would put one picture and one name on two different things, so a doubt keeps the files apart, a row each.
 *
 * @param files - The call's files, in order.
 * @param kindOf - How the card shows a file.
 * @returns The images that stand as pictures, and the parts, in the order each one's first file was sent.
 */
export const groupDeliveredFiles = <File extends DeliveryEntry>(
  files: readonly File[],
  kindOf: (file: File) => DeliveryDisplayKind,
): Readonly<{ images: readonly File[]; parts: ReadonlyArray<DeliveredPart<File>> }> => {
  const isModel = (file: File): boolean => kindOf(file) === 'model';
  const primaries = new Map<string, File>();
  for (const file of files) {
    if (file.path.startsWith(artifactRoot) && isModel(file) && !primaries.has(folderOf(file.path))) {
      primaries.set(folderOf(file.path), file);
    }
  }
  const companions = new Map<File, File[]>();
  const images: File[] = [];
  const principals: File[] = [];
  for (const file of files) {
    const primary = file.path.startsWith(artifactRoot) ? primaries.get(folderOf(file.path)) : undefined;
    if (primary !== undefined && primary !== file && !isModel(file)) {
      companions.set(primary, [...(companions.get(primary) ?? []), file]);
    } else if (kindOf(file) === 'image') {
      images.push(file);
    } else {
      principals.push(file);
    }
  }

  const candidates = new Map<string, File[]>();
  for (const file of principals) {
    const key = `${deliveryPlaceOf(file.path)}\n${deliveryStemOf(file.name).toLowerCase()}`;
    candidates.set(key, [...(candidates.get(key) ?? []), file]);
  }
  const groupOf = new Map<File, readonly File[]>();
  for (const candidate of candidates.values()) {
    const sources = [...new Set(candidate.flatMap((file) => (file.source === undefined ? [] : [file.source])))];
    const bySource =
      sources.length <= 1
        ? [candidate]
        : [
            ...sources.map((source) => candidate.filter((file) => file.source === source)),
            ...candidate.filter((file) => file.source === undefined).map((file) => [file]),
          ];
    for (const group of bySource) {
      const formats = group.map((file) => deliveryFormatOf(file.name));
      const hasTwoOfOneFormat = new Set(formats).size !== formats.length;
      for (const joined of hasTwoOfOneFormat ? group.map((file) => [file]) : [group]) {
        for (const file of joined) {
          groupOf.set(file, joined);
        }
      }
    }
  }

  const parts: Array<DeliveredPart<File>> = [];
  const drawn = new Set<readonly File[]>();
  for (const file of principals) {
    const group = groupOf.get(file)!;
    if (!drawn.has(group)) {
      drawn.add(group);
      const source = group.find((member) => member.source !== undefined)?.source;
      parts.push({
        key: group[0]!.path,
        name: deliveryStemOf(group[0]!.name),
        ...(source === undefined ? {} : { source }),
        files: group.flatMap((member) => [member, ...(companions.get(member) ?? [])]),
      });
    }
  }
  return { images, parts };
};

/**
 * The card's blocks (D15). Views of one source, or of none, stand over every row as one block. Views of several sources
 * split the rows by source, each source's rows under its own views, in the order its first row was sent; rows of no
 * viewed source close the card as a block of their own.
 *
 * @param rows - The card's part rows.
 * @param views - The call's views, in order.
 * @returns The blocks, in order.
 */
export const deliverySectionsOf = <
  Row extends Readonly<{ source?: string }>,
  View extends Readonly<{ source?: string }>,
>(
  rows: readonly Row[],
  views: readonly View[],
): ReadonlyArray<DeliverySection<Row, View>> => {
  const sources = [...new Set(views.map((view) => view.source))];
  if (sources.length <= 1) {
    return [{ ...(sources[0] === undefined ? {} : { source: sources[0] }), views, rows }];
  }
  const viewed = new Set(sources);
  const ordered = [
    ...new Set(rows.flatMap((row) => (row.source !== undefined && viewed.has(row.source) ? [row.source] : []))),
  ];
  const rest = rows.filter((row) => row.source === undefined || !viewed.has(row.source));
  return [
    ...ordered.map((source) => ({
      source,
      views: views.filter((view) => view.source === source),
      rows: rows.filter((row) => row.source === source),
    })),
    ...(rest.length === 0 ? [] : [{ views: [], rows: rest }]),
  ];
};

/**
 * Words as a file-name stem: lower case, letters and digits joined by `-`. The `send_files` handler names a capture
 * sent as a file by the same rule (`slugCaption` in `handle-send-files.ts`), so the archive and its entries agree.
 *
 * @param text - A caption or a label.
 * @param fallback - The stem when nothing is left.
 * @returns For example `card-holder-print-files` for "Card holder: print files".
 */
export const deliverySlug = (text: string, fallback = 'capture'): string => {
  const slug = text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 80)
    .replace(/-+$/u, '');
  return slug === '' ? fallback : slug;
};

/**
 * The name "Download all" saves its archive under: the caption, slugged.
 *
 * @param caption - The call's caption.
 * @returns For example `card-holder-print-files.zip`.
 */
export const deliveryArchiveName = (caption: string): string => `${deliverySlug(caption, 'files')}.zip`;

/** What a view's saved name needs: its label, and whether it is a capture or a project image. */
export type NamedView = Readonly<{ label: string; path: string; isCapture: boolean }>;

/**
 * What a view is called when it is saved (decision 6): a project image keeps its own name; a capture takes its label,
 * slugged, with its position among the views when two labels slug alike. A capture's stored name is a hash.
 *
 * @param view - The view.
 * @param views - Every view of the call, in order.
 * @param extension - The saved picture's extension.
 * @returns For example `cable-notch.webp`.
 */
export const deliveredViewName = (view: NamedView, views: readonly NamedView[], extension: string): string => {
  if (!view.isCapture) {
    return view.path.slice(view.path.lastIndexOf('/') + 1);
  }
  const stem = deliverySlug(view.label, 'view');
  const alike = views.filter((other) => other.isCapture && deliverySlug(other.label, 'view') === stem);
  return `${stem}${alike.length > 1 ? `-${String(alike.indexOf(view) + 1)}` : ''}.${extension}`;
};
