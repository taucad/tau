/** The data of one USDA layer: prim specs, property specs and list ops, as the AOUSD core specification names them. */

/** The text is not USDA; the message carries the file and the line. */
export class UsdaSyntaxError extends Error {
  public override readonly name = 'UsdaSyntaxError';
}

/** `@path@` as a value. */
export type AssetValue = { readonly kind: 'asset'; readonly path: string };
/** `<path>` as a value. */
export type PathValue = { readonly kind: 'path'; readonly path: string };
/** `{ type key = value }`. */
export type DictionaryValue = { readonly kind: 'dictionary'; readonly entries: ReadonlyMap<string, UsdValue> };
/** One reference, payload, inherit or sublayer. An empty `asset` is this layer stack, an empty `primPath` the default prim. */
export type ArcItem = { readonly kind: 'arc'; readonly asset: string; readonly primPath: string };
/** A value; `null` is `None`, which blocks weaker opinions. */
export type UsdValue =
  | number
  | string
  | boolean
  // oxlint-disable-next-line typescript/no-restricted-types -- `undefined` already means that nothing is written
  | null
  | readonly UsdValue[]
  | AssetValue
  | PathValue
  | DictionaryValue
  | ArcItem;

/** The edits a list op can hold. */
export type ListEdit = 'explicit' | 'delete' | 'add' | 'prepend' | 'append' | 'reorder';
/** An SdfListOp: the whole list, or edits of a weaker one. */
export type ListOp<Item> = Partial<Record<ListEdit, readonly Item[]>>;

/** `def`, `over` or `class`. */
export type Specifier = 'def' | 'over' | 'class';

/** One layer's opinion of an attribute. */
export type AttributeSpec = {
  readonly kind: 'attribute';
  typeName: string;
  /** `undefined` when the layer gives none. */
  value: UsdValue | undefined;
  connections: ListOp<string> | undefined;
  readonly metadata: Map<string, UsdValue>;
};

/** One layer's opinion of a relationship. */
export type RelationshipSpec = {
  readonly kind: 'relationship';
  targets: ListOp<string> | undefined;
  readonly metadata: Map<string, UsdValue>;
};

/** An attribute or a relationship. */
export type PropertySpec = AttributeSpec | RelationshipSpec;

/** One layer's opinion of a prim. */
export type PrimSpec = {
  specifier: Specifier;
  typeName: string;
  readonly metadata: Map<string, UsdValue>;
  /** `references`, `payload`, `inherits`, `specializes`, `apiSchemas` and `variantSets`. */
  readonly lists: Map<string, ListOp<UsdValue>>;
  readonly properties: Map<string, PropertySpec>;
  readonly children: Map<string, PrimSpec>;
  /** By set and then by variant. */
  readonly variantSets: Map<string, Map<string, PrimSpec>>;
};

/** One parsed layer. */
export type Layer = {
  /** Rooted path of the file it was read from. */
  readonly identifier: string;
  readonly metadata: Map<string, UsdValue>;
  readonly subLayers: string[];
  /** The pseudo-root; its children are the root prims. */
  readonly root: PrimSpec;
  /** What the text says that this composer leaves out, in words. */
  readonly unsupported: string[];
};

/**
 * A prim spec without opinions.
 *
 * @param specifier - `def`, `over` or `class`.
 * @param typeName - The schema type, such as `Xform`.
 * @returns The spec.
 */
export const createPrimSpec = (specifier: Specifier, typeName = ''): PrimSpec => ({
  specifier,
  typeName,
  metadata: new Map(),
  lists: new Map(),
  properties: new Map(),
  children: new Map(),
  variantSets: new Map(),
});

/**
 * A layer without opinions.
 *
 * @param identifier - Rooted path of its file.
 * @returns The layer.
 */
export const createLayer = (identifier: string): Layer => ({
  identifier,
  metadata: new Map(),
  subLayers: [],
  root: createPrimSpec('def'),
  unsupported: [],
});

/**
 * Whether a value is one of the tagged kinds.
 *
 * @param value - Any value.
 * @param kind - The kind asked for.
 * @returns Whether it is.
 */
export const isKind = <Kind extends 'asset' | 'path' | 'dictionary' | 'arc'>(
  value: UsdValue | undefined,
  kind: Kind,
): value is Extract<UsdValue, { readonly kind: Kind }> =>
  typeof value === 'object' && value !== null && 'kind' in value && value.kind === kind;
