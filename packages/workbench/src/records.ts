import { z } from 'zod';
import {
  namedLayoutSchema,
  workbenchDeviceSchema,
  workbenchEntriesSchema,
  workbenchLayoutSchema,
  workbenchViewSchema,
} from '#records.schema.js';
import { recordWithoutUnknownPanes } from '#unknown-panes.js';
import { workbenchLayoutIdSchema, workbenchViewIdSchema } from '#workbench-ids.js';

/** Why record bytes cannot be adopted. @public */
export type WorkbenchRecordRefusal = 'INVALID_RECORD' | 'NEWER_RECORD';

/**
 * A bounded read keeps invalid bytes untouched. A current record may have dropped panes this build does not know
 * (`unknownPanes`, each id once): the rest of the record applies, and the reader reports the drop as a warning.
 *
 * @public
 */
export type WorkbenchRecordRead<Value> =
  | Readonly<{ status: 'current'; record: Value; unknownPanes?: readonly string[] }>
  | Readonly<{ status: 'invalid-preserved'; code: WorkbenchRecordRefusal; message: string }>;

/** One strict record reader and canonical writer. @public */
export type WorkbenchRecordCodec<Schema extends z.ZodType> = Readonly<{
  schema: Schema;
  read(bytes: Uint8Array<ArrayBuffer>): WorkbenchRecordRead<z.output<Schema>>;
  serialize(record: z.input<Schema>): string;
}>;

const maxBytes = 64 * 1024;
/* A key that names one file: a single path segment of letters, digits, `_` and `-`. A device record's key is its working
 * copy's (project identity W5), which a migrated copy shares with its project id; this checks only that it is a safe
 * file name, not what kind of id it is. */
const recordKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/u);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const hasPrototypeKey = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypeKey(item));
  }
  return Object.entries(value).some(([key, nested]) => key === '__proto__' || hasPrototypeKey(nested));
};

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => sorted(item));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, nested]) => [key, sorted(nested)]),
    );
  }
  return value;
};

/** Display toggles an earlier Tau wrote that no longer mean anything: post-processing is always on. */
const retiredDisplayKeys: ReadonlySet<string> = new Set(['postProcessing']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A view's fields without its retired display toggles, so a file an earlier Tau wrote still reads. */
const withoutRetiredDisplay = (view: unknown): unknown =>
  isPlainObject(view) && isPlainObject(view['display'])
    ? {
        ...view,
        display: Object.fromEntries(Object.entries(view['display']).filter(([key]) => !retiredDisplayKeys.has(key))),
      }
    : view;

/** A named layout with each view's retired display toggles dropped. */
const namedLayoutWithoutRetiredDisplay = (layout: unknown): unknown =>
  isPlainObject(layout) && Array.isArray(layout['views'])
    ? { ...layout, views: layout['views'].map((view) => withoutRetiredDisplay(view)) }
    : layout;

type CodecOptions = Readonly<{
  /** Rewrites what an earlier Tau wrote before validation. */
  upgrade?: (value: unknown) => unknown;
  /** Whether the record names panes, which a read drops when this build does not know them. */
  namesPanes?: boolean;
}>;

const codec = <Schema extends z.ZodType>(
  name: string,
  schema: Schema,
  { upgrade = (value) => value, namesPanes = false }: CodecOptions = {},
): WorkbenchRecordCodec<Schema> => ({
  schema,
  read(bytes) {
    const invalid = (detail: string): WorkbenchRecordRead<z.output<Schema>> => ({
      status: 'invalid-preserved',
      code: 'INVALID_RECORD',
      message: `The ${name} record is invalid: ${detail}`,
    });
    if (bytes.byteLength > maxBytes) {
      return invalid('it exceeds 64 KiB.');
    }
    let value: unknown;
    try {
      value = JSON.parse(decoder.decode(bytes)) as unknown;
    } catch {
      return invalid('it is not UTF-8 JSON.');
    }
    try {
      if (hasPrototypeKey(value)) {
        return invalid('it contains __proto__.');
      }
    } catch {
      return invalid('its structure is too deeply nested.');
    }
    if (
      value !== null &&
      typeof value === 'object' &&
      'version' in value &&
      typeof value.version === 'number' &&
      value.version > 1
    ) {
      return {
        status: 'invalid-preserved',
        code: 'NEWER_RECORD',
        message: `The ${name} record was written by a newer Tau. Update Tau to use it.`,
      };
    }
    let result: z.ZodSafeParseResult<z.output<Schema>>;
    let unknownPanes: readonly string[] = [];
    try {
      const upgraded = upgrade(value);
      const tolerated = namesPanes ? recordWithoutUnknownPanes(upgraded) : { record: upgraded, dropped: [] };
      unknownPanes = tolerated.dropped;
      result = schema.safeParse(tolerated.record);
    } catch {
      return invalid('its structure is too deeply nested.');
    }
    return result.success
      ? { status: 'current', record: result.data, ...(unknownPanes.length > 0 ? { unknownPanes } : {}) }
      : invalid(
          result.error.issues
            .map((issue) => `${issue.path.length === 0 ? 'record' : issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        );
  },
  serialize(record) {
    if (hasPrototypeKey(record)) {
      throw new TypeError('Workbench records cannot contain __proto__.');
    }
    const text = `${JSON.stringify(sorted(schema.parse(record)), null, 2)}\n`;
    if (encoder.encode(text).byteLength > maxBytes) {
      throw new RangeError('Workbench record exceeds 64 KiB.');
    }
    return text;
  },
});

/**
 * Strict codecs for the three live records and two future file shapes. The records that name panes (layout, named
 * layout, device) drop a pane id this build does not know instead of refusing the record: a tab naming it leaves its
 * lane, a key naming it leaves `sections` and `panes`, and the read lists it in `unknownPanes`. Serialization stays
 * strict: a record is never written with an unknown pane.
 *
 * @public
 */
export const workbenchRecords = {
  layout: codec('layout', workbenchLayoutSchema, { namesPanes: true }),
  view: codec('view', workbenchViewSchema, { upgrade: withoutRetiredDisplay }),
  entries: codec('entries', workbenchEntriesSchema),
  namedLayout: codec('named layout', namedLayoutSchema, {
    upgrade: namedLayoutWithoutRetiredDisplay,
    namesPanes: true,
  }),
  device: codec('device', workbenchDeviceSchema, { namesPanes: true }),
} as const;

/** Paths for the live project records and file-only future grammars. @public */
export const workbenchPaths = {
  layout: '.tau/workbench/layout.json',
  entries: '.tau/workbench/entries.json',
  view: (id: string): `.tau/workbench/views/${string}.json` =>
    `.tau/workbench/views/${workbenchViewIdSchema.parse(id)}.json`,
  namedLayout: (id: string): `.tau/workbench/layouts/${string}.json` =>
    `.tau/workbench/layouts/${workbenchLayoutIdSchema.parse(id)}.json`,
  /**
   * This device's record of one working copy.
   *
   * @param key - The copy's key.
   * @returns The record's path on the Home filesystem.
   */
  device: (key: string): `/.tau/workbench/${string}.json` => `/.tau/workbench/${recordKeySchema.parse(key)}.json`,
} as const;
