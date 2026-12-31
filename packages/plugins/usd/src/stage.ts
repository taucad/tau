import { applyListOp, compareArcs } from '#composition.js';
import type { ArcPlace } from '#composition.js';
import { absolutePath, childPath, isWithin, parentPath, splitPath, stripVariants } from '#usd-path.js';
import { createLayer, createPrimSpec, isKind } from '#usda-layer.js';
import type { ArcItem, AttributeSpec, Layer, ListOp, PrimSpec, RelationshipSpec, UsdValue } from '#usda-layer.js';
import { identityMatrix, localTransform, multiply } from '#transform.js';
import type { Matrix } from '#transform.js';

/** What an asset path stands for: a layer, or why there is none. */
export type LayerAnswer = Layer | Readonly<{ missing: string }>;
/** Finds the layer behind an asset path written in the layer `anchor`. Everything it can name is loaded before. */
export type LayerSource = (asset: string, anchor: string) => LayerAnswer;

/** An attribute with all opinions of it composed. */
export type ComposedAttribute = Readonly<{
  typeName: string;
  value: UsdValue | undefined;
  /** Absolute paths, in the stage's own names. */
  connections: readonly string[];
}>;

/** Layers that speak of one namespace, strongest first. */
type LayerStack = Readonly<{ id: string; layers: readonly Layer[] }>;

type IndexNode = ArcPlace & {
  readonly stack: LayerStack;
  /** Where this node looks in its layers. */
  readonly path: string;
  readonly parent: IndexNode | undefined;
  children: IndexNode[];
  /** A path under `from` here is the same prim as under `to` in the parent. */
  readonly map: Readonly<{ from: string; to: string }> | undefined;
  /** The variant it stands for, as `{set=variant}`. */
  readonly variant?: string;
  specs?: ReadonlyArray<Readonly<{ layer: Layer; spec: PrimSpec }>>;
};
type Opinion<Spec> = Readonly<{ node: IndexNode; layer: Layer; spec: Spec }>;

const itemKey = (item: UsdValue): string =>
  isKind(item, 'arc') ? `${item.asset}|${item.primPath}` : JSON.stringify(item);

const specAt = (layer: Layer, path: string): PrimSpec | undefined => {
  let spec: PrimSpec | undefined = layer.root;
  for (const part of splitPath(path)) {
    if (part.startsWith('{')) {
      const equals = part.indexOf('=');
      spec = spec.variantSets.get(part.slice(1, equals))?.get(part.slice(equals + 1, -1));
    } else {
      spec = spec.children.get(part);
    }
    if (!spec) {
      return undefined;
    }
  }
  return spec;
};

const text = (value: UsdValue | undefined): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * A stage: the layers of an assembly, composed. Reading is lazy and kept until something is set. What is set goes to a
 * layer of its own that is stronger than the file, so no file changes.
 */
export class Stage {
  /** What could not be composed, once each. */
  public readonly problems = new Set<string>();
  private readonly session: Layer;
  private readonly rootStack: LayerStack;
  private readonly stacks = new Map<string, LayerStack>();
  private indices = new Map<string, readonly IndexNode[] | undefined>();
  private worlds = new Map<string, Matrix>();
  readonly #root: Layer;
  readonly #source: LayerSource;

  public constructor(root: Layer, source: LayerSource) {
    this.#root = root;
    this.#source = source;
    this.session = createLayer(root.identifier);
    this.rootStack = { id: root.identifier, layers: [this.session, ...this.stackOf(root).layers] };
  }

  /** Every layer that the stage has used, the root first. */
  public get layers(): readonly Layer[] {
    return [...new Set([this.#root, ...[...this.stacks.values()].flatMap(({ layers }) => layers)])];
  }

  /** The prim that stands for the whole file: its default prim, or else its first. */
  public get top(): string | undefined {
    const name = text(this.#root.metadata.get('defaultPrim')) ?? this.childNames('/')[0];
    return name === undefined ? undefined : childPath('/', name.replace(/^\//, ''));
  }

  /** Metres in one unit of length. */
  public get metersPerUnit(): number {
    const written = this.#root.metadata.get('metersPerUnit');
    return typeof written === 'number' && Number.isFinite(written) && written > 0 ? written : 0.01;
  }

  /** The axis that points up. */
  public get upAxis(): 'Y' | 'Z' {
    return text(this.#root.metadata.get('upAxis')) === 'Z' ? 'Z' : 'Y';
  }

  /** Whether anything defines a prim here, so that it is not only spoken of. */
  public isDefined(path: string): boolean {
    return this.opinions(path).some(({ spec }) => spec.specifier === 'def');
  }

  /** The schema type, such as `Xform`; empty when nothing says. */
  public typeName(path: string): string {
    return this.opinions(path).find(({ spec }) => spec.typeName !== '')?.spec.typeName ?? '';
  }

  /** The strongest value of a prim's metadata. */
  public metadata(path: string, field: string): UsdValue | undefined {
    return this.opinions(path)
      .find(({ spec }) => spec.metadata.has(field))
      ?.spec.metadata.get(field);
  }

  /** The API schemas applied to a prim. */
  public apiSchemas(path: string): string[] {
    return this.list(this.index(path), 'apiSchemas').flatMap(({ item }) => text(item) ?? []);
  }

  /** The names of a prim's children, in the order in which the weakest layer has them. */
  public childNames(path: string): string[] {
    if (this.metadata(path, 'active') === false) {
      return [];
    }
    const names = new Set<string>();
    for (const { spec } of this.opinions(path).toReversed()) {
      for (const name of spec.children.keys()) {
        names.add(name);
      }
    }
    return [...names];
  }

  /**
   * The prims that are really there, each before those in it: defined, active, and no `class`.
   *
   * @param from - Where to begin; it comes first unless it is the pseudo-root.
   * @yields The path of each.
   */
  public *prims(from = '/'): Generator<string> {
    if (from !== '/') {
      const { specifier } = this.opinions(from).find(({ spec }) => spec.specifier !== 'over')?.spec ?? {};
      if (specifier !== 'def' || this.metadata(from, 'active') === false) {
        return;
      }
      yield from;
    }
    for (const name of this.childNames(from)) {
      yield* this.prims(childPath(from, name));
    }
  }

  /** The names of the properties that anything gives a prim. */
  public propertyNames(path: string): string[] {
    return [...new Set(this.opinions(path).flatMap(({ spec }) => [...spec.properties.keys()]))];
  }

  /** An attribute, or `undefined` when nothing speaks of it. */
  public attribute(path: string, name: string): ComposedAttribute | undefined {
    const opinions = this.attributeOpinions(path, name);
    if (opinions.length === 0) {
      return undefined;
    }
    const strongest = opinions.find(({ spec }) => spec.value !== undefined);
    return {
      typeName: (strongest ?? opinions[0]!).spec.typeName,
      value: strongest?.spec.value ?? undefined,
      connections: this.targetPaths(opinions, ({ connections }) => connections),
    };
  }

  /** The value of an attribute. */
  public value(path: string, name: string): UsdValue | undefined {
    return this.attribute(path, name)?.value;
  }

  /** The strongest value of an attribute's metadata. */
  public attributeMetadata(path: string, name: string, field: string): UsdValue | undefined {
    return this.attributeOpinions(path, name)
      .find(({ spec }) => spec.metadata.has(field))
      ?.spec.metadata.get(field);
  }

  /** The strongest value of a relationship's metadata. */
  public relationshipMetadata(path: string, name: string, field: string): UsdValue | undefined {
    return this.opinions(path)
      .map(({ spec }) => spec.properties.get(name)?.metadata.get(field))
      .find((value) => value !== undefined);
  }

  /** The prims that a relationship names. */
  public targets(path: string, name: string): string[] {
    const opinions = this.opinions(path).flatMap(({ node, layer, spec }) => {
      const property = spec.properties.get(name);
      return property?.kind === 'relationship' ? [{ node, layer, spec: property }] : [];
    });
    return this.targetPaths(opinions, ({ targets }) => targets);
  }

  /** The file that a path names, from the layer that says so. `undefined` when there is no such value. */
  public asset(path: string, name: string): Readonly<{ path: string; anchor: string }> | undefined {
    const strongest = this.attributeOpinions(path, name).find(({ spec }) => spec.value !== undefined);
    return isKind(strongest?.spec.value, 'asset')
      ? { path: strongest.spec.value.path, anchor: strongest.layer.identifier }
      : undefined;
  }

  /** The variants of a prim's sets, and which one each has chosen. */
  public variantSets(
    path: string,
  ): Array<Readonly<{ name: string; variants: readonly string[]; chosen: string | undefined }>> {
    const nodes = this.index(path);
    const names = new Set(
      nodes.flatMap((node) => this.list([node], 'variantSets').flatMap(({ item }) => text(item) ?? [])),
    );
    return [...names].map((name) => ({
      name,
      variants: [
        ...new Set(this.opinions(path).flatMap(({ spec }) => [...(spec.variantSets.get(name)?.keys() ?? [])])),
      ],
      chosen: this.selection(nodes, name),
    }));
  }

  /** Whether the file that was opened writes a value of this attribute here itself, also in a chosen variant. */
  public isWrittenInRoot(path: string, attribute: string): boolean {
    return this.attributeOpinions(path, attribute).some(
      ({ node, layer, spec }) => layer === this.#root && spec.value !== undefined && stripVariants(node.path) === path,
    );
  }

  /** Whether the file that was opened gives a prim its variant sets itself. */
  public hasVariantSetsInRoot(path: string): boolean {
    return this.opinions(path).some(
      ({ node, layer, spec }) =>
        layer === this.#root && spec.lists.has('variantSets') && stripVariants(node.path) === path,
    );
  }

  /** The way from a prim's space to the stage's. */
  public worldTransform(path: string): Matrix {
    if (path === '/') {
      return identityMatrix;
    }
    const known = this.worlds.get(path);
    if (known) {
      return known;
    }
    const { value: order } = this.attribute(path, 'xformOpOrder') ?? {};
    const parent = this.worldTransform(parentPath(path));
    let world = parent;
    if (Array.isArray(order)) {
      const local = localTransform(order.map(String), (name) => this.value(path, name));
      if (local.unknown !== undefined) {
        this.problems.add(`${path}: “${local.unknown}” cannot be used to place it`);
      }
      world = local.resets ? local.matrix : multiply(local.matrix, parent);
    }
    this.worlds.set(path, world);
    return world;
  }

  /** Give an attribute a value, over what the files say. */
  // oxlint-disable-next-line max-params -- A place, and the type and value to write there.
  public set(path: string, name: string, typeName: string, value: UsdValue): void {
    const spec: AttributeSpec = { kind: 'attribute', typeName, value, connections: undefined, metadata: new Map() };
    this.sessionSpec(path).properties.set(name, spec);
    // Which opinions there are stays as it was, but for the ones that this layer has now.
    for (let at = path; at !== '/'; at = parentPath(at)) {
      const [strongest] = this.indices.get(at) ?? [];
      if (strongest) {
        strongest.specs = undefined;
      }
    }
    this.worlds = new Map();
  }

  /** Choose a variant, over what the files say. */
  public choose(path: string, set: string, variant: string): void {
    const { metadata } = this.sessionSpec(path);
    const before = metadata.get('variants');
    const entries = new Map(isKind(before, 'dictionary') ? before.entries : []);
    entries.set(set, variant);
    metadata.set('variants', { kind: 'dictionary', entries });
    this.indices = new Map();
    this.worlds = new Map();
  }

  private sessionSpec(path: string): PrimSpec {
    let spec = this.session.root;
    for (const name of splitPath(path)) {
      const child = spec.children.get(name) ?? createPrimSpec('over');
      spec.children.set(name, child);
      spec = child;
    }
    return spec;
  }

  private stackOf(root: Layer): LayerStack {
    const known = this.stacks.get(root.identifier);
    if (known) {
      return known;
    }
    const layers: Layer[] = [];
    const visit = (layer: Layer, above: readonly string[]): void => {
      if (above.includes(layer.identifier)) {
        this.problems.add(`${layer.identifier} has itself as a sublayer`);
        return;
      }
      layers.push(layer);
      for (const asset of layer.subLayers) {
        const found = this.layerAt(asset, layer.identifier);
        if (found) {
          visit(found, [...above, layer.identifier]);
        }
      }
    };
    visit(root, []);
    const stack = { id: root.identifier, layers };
    this.stacks.set(root.identifier, stack);
    return stack;
  }

  private layerAt(asset: string, anchor: string): Layer | undefined {
    const answer = this.#source(asset, anchor);
    if ('missing' in answer) {
      this.problems.add(answer.missing);
      return undefined;
    }
    return answer;
  }

  private specsOf(node: IndexNode): NonNullable<IndexNode['specs']> {
    node.specs ??= node.stack.layers.flatMap((layer) => {
      const spec = specAt(layer, node.path);
      return spec ? [{ layer, spec }] : [];
    });
    return node.specs;
  }

  /** Every opinion of a prim, strongest first. */
  private opinions(path: string): Array<Opinion<PrimSpec>> {
    return this.index(path).flatMap((node) => this.specsOf(node).map(({ layer, spec }) => ({ node, layer, spec })));
  }

  private attributeOpinions(path: string, name: string): Array<Opinion<AttributeSpec>> {
    return this.opinions(path).flatMap(({ node, layer, spec }) => {
      const property = spec.properties.get(name);
      return property?.kind === 'attribute' ? [{ node, layer, spec: property }] : [];
    });
  }

  /** A list that several layers edit, with the layer that each item is from. */
  private list(nodes: readonly IndexNode[], field: string): Array<Readonly<{ item: UsdValue; layer: Layer }>> {
    let items: Array<Readonly<{ item: UsdValue; layer: Layer }>> = [];
    for (const { layer, spec } of nodes.flatMap((node) => this.specsOf(node)).toReversed()) {
      const edits = spec.lists.get(field);
      if (edits) {
        const from = Object.fromEntries(
          Object.entries(edits).map(([edit, values]) => [edit, values.map((item) => ({ item, layer }))]),
        );
        items = applyListOp(items, from, ({ item }) => itemKey(item));
      }
    }
    return items;
  }

  private targetPaths<Spec extends AttributeSpec | RelationshipSpec>(
    opinions: ReadonlyArray<Opinion<Spec>>,
    edits: (spec: Spec) => ListOp<string> | undefined,
  ): string[] {
    let paths: string[] = [];
    for (const { node, spec } of opinions.toReversed()) {
      const mapped = Object.fromEntries(
        Object.entries(edits(spec) ?? {}).map(([edit, targets]) => [
          edit,
          targets.flatMap((target) => this.inStage(node, absolutePath(target, stripVariants(node.path))) ?? []),
        ]),
      );
      paths = applyListOp(paths, mapped, (path) => path);
    }
    return paths;
  }

  /**
   * What the stage calls something that a layer names. `undefined` when it is outside what an arc brings in from another
   * file. An arc within one file leaves such a path as it is, because the stage has that place too.
   */
  private inStage(node: IndexNode, path: string): string | undefined {
    let found = path;
    for (let at: IndexNode | undefined = node; at; at = at.parent) {
      if (at.map) {
        if (isWithin(found, at.map.from)) {
          found = `${at.map.to}${found.slice(at.map.from.length)}`;
        } else if (at.stack.id !== at.parent?.stack.id) {
          return undefined;
        }
      }
    }
    return found;
  }

  private selection(nodes: readonly IndexNode[], set: string): string | undefined {
    for (const { spec } of nodes.flatMap((node) => this.specsOf(node))) {
      const variants = spec.metadata.get('variants');
      const chosen = isKind(variants, 'dictionary') ? text(variants.entries.get(set)) : undefined;
      if (chosen !== undefined) {
        return chosen;
      }
    }
    return undefined;
  }

  /** The nodes that can speak of a prim, strongest first. */
  private index(path: string): readonly IndexNode[] {
    if (this.indices.has(path)) {
      return this.indices.get(path) ?? [];
    }
    let root: IndexNode;
    if (path === '/') {
      root = {
        stack: this.rootStack,
        path,
        arc: 'root',
        depth: 0,
        order: 0,
        parent: undefined,
        children: [],
        map: undefined,
      };
    } else {
      const [above] = this.index(parentPath(path));
      if (!above) {
        return [];
      }
      const name = path.slice(path.lastIndexOf('/') + 1);
      const copy = (node: IndexNode, parent: IndexNode | undefined): IndexNode => {
        const { specs: _specs, ...rest } = node;
        const own: IndexNode = { ...rest, parent, children: [], path: childPath(node.path, name) };
        own.children = node.children.map((child) => copy(child, own));
        return own;
      };
      root = copy(above, undefined);
      for (const node of inOrder(root)) {
        this.expandArcs(node, path);
      }
      this.expandVariants(root, path);
    }
    const nodes = inOrder(root);
    // A prim that nothing speaks of has no index, and nor has anything in it.
    const found = path === '/' || nodes.some((node) => this.specsOf(node).length > 0) ? nodes : undefined;
    this.indices.set(path, found);
    return found ?? [];
  }

  /** Add what a node's references, payloads and inherits bring, and what those bring in turn. */
  private expandArcs(node: IndexNode, primPath: string): void {
    if (this.list([node], 'specializes').length > 0) {
      this.problems.add(`${primPath}: “specializes” is left out`);
    }
    for (const arc of ['inherits', 'references', 'payload'] as const) {
      for (const [order, { item, layer }] of this.list([node], arc).entries()) {
        if (isKind(item, 'arc')) {
          this.expandArc({ node, primPath, arc, order, item, layer });
        }
      }
    }
  }

  private expandArc(input: {
    node: IndexNode;
    primPath: string;
    arc: 'inherits' | 'references' | 'payload';
    order: number;
    item: ArcItem;
    layer: Layer;
  }): void {
    const { node, primPath, arc, order, item, layer } = input;
    let { stack } = node;
    if (item.asset !== '') {
      const target = this.layerAt(item.asset, layer.identifier);
      if (!target) {
        return;
      }
      stack = this.stackOf(target);
    }
    const named =
      item.primPath ||
      text(stack.layers.find(({ metadata }) => metadata.has('defaultPrim'))?.metadata.get('defaultPrim'));
    if (named === undefined) {
      this.problems.add(`${primPath}: “${item.asset}” does not say which of its prims stands for it (defaultPrim)`);
      return;
    }
    const target = absolutePath(
      item.primPath === '' ? `/${named.replace(/^\//, '')}` : named,
      stripVariants(node.path),
    );
    if (!stack.layers.some((from) => specAt(from, target))) {
      // A class that nobody has written yet is no mistake.
      if (arc !== 'inherits') {
        this.problems.add(`${primPath}: there is no ${target} in “${item.asset || stack.id}”`);
      }
      return;
    }
    for (let at: IndexNode | undefined = node; at; at = at.parent) {
      const here = stripVariants(at.path);
      if (at.stack.id === stack.id && (isWithin(here, target) || isWithin(target, here))) {
        this.problems.add(`${primPath}: it brings itself in, through ${target} of “${item.asset || stack.id}”`);
        return;
      }
    }
    const child: IndexNode = {
      stack,
      path: target,
      arc,
      depth: splitPath(primPath).length,
      order,
      parent: node,
      children: [],
      map: { from: target, to: stripVariants(node.path) },
    };
    adopt(node, child);
    this.expandArcs(child, primPath);
  }

  /** Add the chosen variants until each set with a choice has one. A variant can bring sets of its own. */
  private expandVariants(root: IndexNode, primPath: string): void {
    const depth = splitPath(primPath).length;
    const expandNext = (): boolean => {
      const nodes = inOrder(root);
      for (const node of nodes) {
        for (const [order, { item }] of this.list([node], 'variantSets').entries()) {
          const set = text(item) ?? '';
          const chosen = this.selection(nodes, set);
          const isExpanded = node.children.some(
            (child) => child.depth === depth && child.variant?.startsWith(`{${set}=`) === true,
          );
          if (chosen !== undefined && !isExpanded) {
            const variant = `{${set}=${chosen}}`;
            const child: IndexNode = {
              stack: node.stack,
              path: `${node.path}${variant}`,
              arc: 'variant',
              depth,
              order,
              parent: node,
              children: [],
              map: undefined,
              variant,
            };
            adopt(node, child);
            this.expandArcs(child, primPath);
            return true;
          }
        }
      }
      return false;
    };
    while (expandNext()) {
      // Each round adds one variant, and there are only so many sets.
    }
  }
}

const inOrder = (node: IndexNode): IndexNode[] => [node, ...node.children.flatMap((child) => inOrder(child))];

const adopt = (parent: IndexNode, child: IndexNode): void => {
  parent.children = [...parent.children, child].toSorted(compareArcs);
};
