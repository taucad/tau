import { UsdaSyntaxError, createLayer, createPrimSpec } from '#usda-layer.js';
import type {
  ArcItem,
  AttributeSpec,
  DictionaryValue,
  Layer,
  ListEdit,
  ListOp,
  PrimSpec,
  RelationshipSpec,
  UsdValue,
} from '#usda-layer.js';

type TokenKind = 'sign' | 'text' | 'asset' | 'path' | 'number' | 'name' | 'end';
type Token = { readonly kind: TokenKind; readonly value: string; readonly line: number };

/** Whether a word is one of the list edits; the others are whole lists. */
const isListEdit = (word: string): word is Exclude<ListEdit, 'explicit'> =>
  ['prepend', 'append', 'delete', 'add', 'reorder'].includes(word);
const arcFields = new Set(['references', 'payload', 'inherits', 'specializes']);
const listFields = new Set([...arcFields, 'apiSchemas', 'variantSets']);
const escapes: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '0': '\0', a: '\u0007' };

/** Tokens at one place: blanks and comments, then exactly one of the kinds. */
const blank = /(?:[\t\n\r ]+|#[^\n]*|\/\/[^\n]*|\/\*[\S\s]*?\*\/)*/y;
const token =
  /(?<sign>[(),:;=[\]{}])|(?<longText>"""(?:\\[\S\s]|(?!""")[\S\s])*"""|'''(?:\\[\S\s]|(?!''')[\S\s])*''')|(?<text>"(?:\\.|[^\n"\\])*"|'(?:\\.|[^\n'\\])*')|@@@(?<longAsset>(?:\\@@@|(?!@@@)[\S\s])*)@@@|@(?<asset>[^\n@]*)@|<(?<path>[^\n>]*)>|(?<number>-inf\b|[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)|(?<name>[A-Z_a-z\u0080-\uFFFF][\w\u0080-\uFFFF]*(?:[.:][A-Z_a-z\u0080-\uFFFF][\w\u0080-\uFFFF]*)*)/y;

const unescapeText = (text: string): string =>
  text.replaceAll(/\\(?:x(?<hex>[\dA-Fa-f]{2})|(?<letter>[\S\s]))/g, (_whole, hex?: string, letter?: string) =>
    hex === undefined ? (escapes[letter ?? ''] ?? letter ?? '') : String.fromCodePoint(Number.parseInt(hex, 16)),
  );

const tokenize = (text: string, start: number, file: string): Token[] => {
  const tokens: Token[] = [];
  let line = 1;
  let counted = 0;
  const lineAt = (offset: number): number => {
    for (; counted < offset; counted++) {
      if (text.codePointAt(counted) === 10) {
        line++;
      }
    }
    return line;
  };
  let at = start;
  for (;;) {
    blank.lastIndex = at;
    blank.exec(text);
    at = blank.lastIndex;
    if (at >= text.length) {
      tokens.push({ kind: 'end', value: '', line: lineAt(at) });
      return tokens;
    }
    token.lastIndex = at;
    const groups = token.exec(text)?.groups;
    if (!groups) {
      throw new UsdaSyntaxError(
        `${file}:${lineAt(at)}: “${text.slice(at, at + 12).split('\n')[0]}” cannot be read here`,
      );
    }
    const here = lineAt(at);
    const add = (kind: TokenKind, value: string): void => {
      tokens.push({ kind, value, line: here });
    };
    if (groups['sign'] !== undefined) {
      add('sign', groups['sign']);
    } else if (groups['longText'] !== undefined) {
      add('text', unescapeText(groups['longText'].slice(3, -3)));
    } else if (groups['text'] !== undefined) {
      add('text', unescapeText(groups['text'].slice(1, -1)));
    } else if (groups['longAsset'] !== undefined) {
      add('asset', groups['longAsset'].replaceAll(String.raw`\@@@`, '@@@'));
    } else if (groups['asset'] !== undefined) {
      add('asset', groups['asset']);
    } else if (groups['path'] !== undefined) {
      add('path', groups['path']);
    } else if (groups['number'] === undefined) {
      add('name', groups['name']!);
    } else {
      add('number', groups['number']);
    }
    at = token.lastIndex;
  }
};

class UsdaReader {
  readonly #tokens: readonly Token[];
  readonly #layer: Layer;
  private at = 0;

  public constructor(tokens: readonly Token[], layer: Layer) {
    this.#tokens = tokens;
    this.#layer = layer;
  }

  public read(): void {
    const { root, metadata, subLayers } = this.#layer;
    if (this.is('(')) {
      this.metadata({ into: metadata, subLayers });
    }
    while (this.peek().kind !== 'end') {
      this.prim(root);
    }
  }

  private peek(ahead = 0): Token {
    return this.#tokens[Math.min(this.at + ahead, this.#tokens.length - 1)]!;
  }

  private next(): Token {
    const found = this.peek();
    this.at++;
    return found;
  }

  private fail(wanted: string, found = this.peek()): never {
    const name = found.kind === 'end' ? 'the end of the file' : `“${found.value}”`;
    throw new UsdaSyntaxError(`${this.#layer.identifier}:${found.line}: expected ${wanted}, found ${name}`);
  }

  private is(value: string, ahead = 0): boolean {
    const found = this.peek(ahead);
    return (found.kind === 'sign' || found.kind === 'name') && found.value === value;
  }

  private take(value: string): boolean {
    const found = this.is(value);
    if (found) {
      this.at++;
    }
    return found;
  }

  private expect(value: string): void {
    if (!this.take(value)) {
      this.fail(`“${value}”`);
    }
  }

  private expectKind(kind: TokenKind, words: string): string {
    if (this.peek().kind !== kind) {
      this.fail(words);
    }
    return this.next().value;
  }

  private leaveOut(what: string, line = this.peek().line): void {
    this.#layer.unsupported.push(`${this.#layer.identifier}:${line}: ${what}`);
  }

  /** `open item, item; item close`, with the separators USDA is lax about. */
  private *items(open: string, close: string): Generator<void> {
    this.expect(open);
    for (;;) {
      while (this.is(',') || this.is(';')) {
        this.at++;
      }
      if (this.take(close)) {
        return;
      }
      yield;
    }
  }

  private listEdit(): ListEdit {
    const { kind, value } = this.peek();
    if (kind === 'name' && isListEdit(value) && this.peek(1).kind === 'name') {
      this.at++;
      return value;
    }
    return 'explicit';
  }

  private metadata(target: {
    into: Map<string, UsdValue>;
    lists?: Map<string, ListOp<UsdValue>>;
    subLayers?: string[];
  }): void {
    for (const _ of this.items('(', ')')) {
      if (this.peek().kind === 'text') {
        target.into.set('comment', this.next().value);
        continue;
      }
      const { line } = this.peek();
      const edit = this.listEdit();
      const key = this.expectKind('name', 'the name of a metadata field');
      this.expect('=');
      if (key === 'subLayers' && target.subLayers) {
        target.subLayers.push(...this.arcs().map(({ asset }) => asset));
      } else if (listFields.has(key) && target.lists) {
        const value = arcFields.has(key) ? this.arcs() : this.value();
        const list = target.lists.get(key) ?? {};
        list[edit] = value === null ? [] : Array.isArray(value) ? value : [value];
        target.lists.set(key, list);
      } else {
        const value = this.value();
        if (key === 'relocates' || key === 'expressionVariables' || key === 'clips') {
          this.leaveOut(`“${key}” is left out`, line);
        } else {
          target.into.set(key, value);
        }
      }
    }
  }

  private arcs(): ArcItem[] {
    if (this.take('None')) {
      return [];
    }
    if (!this.is('[')) {
      return [this.arc()];
    }
    const found: ArcItem[] = [];
    for (const _ of this.items('[', ']')) {
      found.push(this.arc());
    }
    return found;
  }

  private arc(): ArcItem {
    const asset = this.peek().kind === 'asset' ? this.next().value : undefined;
    const primPath = this.peek().kind === 'path' ? this.next().value : undefined;
    if (asset === undefined && primPath === undefined) {
      this.fail('an asset path or a prim path');
    }
    if (this.is('(')) {
      // An offset in time: only default values are read, and it does not change those.
      this.metadata({ into: new Map() });
    }
    return { kind: 'arc', asset: asset ?? '', primPath: primPath ?? '' };
  }

  private dictionary(): DictionaryValue {
    const entries = new Map<string, UsdValue>();
    for (const _ of this.items('{', '}')) {
      this.typeName();
      const key = this.next();
      if (key.kind !== 'name' && key.kind !== 'text') {
        this.fail('a key', key);
      }
      this.expect('=');
      entries.set(key.value, this.value());
    }
    return { kind: 'dictionary', entries };
  }

  private value(): UsdValue {
    if (this.is('[') || this.is('(')) {
      const found: UsdValue[] = [];
      for (const _ of this.is('[') ? this.items('[', ']') : this.items('(', ')')) {
        found.push(this.value());
      }
      return found;
    }
    if (this.is('{')) {
      return this.dictionary();
    }
    const { kind, value } = this.peek();
    if (kind === 'sign' || kind === 'end') {
      this.fail('a value');
    }
    this.at++;
    if (kind === 'asset' || kind === 'path') {
      return { kind, path: value };
    }
    if (kind === 'number') {
      return value === '-inf' ? -Infinity : Number(value);
    }
    if (kind === 'name') {
      const words: Readonly<Record<string, UsdValue>> = {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- USDA's own word
        None: null,
        true: true,
        false: false,
        inf: Infinity,
        nan: Number.NaN,
      };
      return Object.hasOwn(words, value) ? words[value]! : value;
    }
    return value;
  }

  private prim(parent: PrimSpec): void {
    const { value: specifier } = this.next();
    if (specifier !== 'def' && specifier !== 'over' && specifier !== 'class') {
      this.at--;
      this.fail('def, over or class');
    }
    const spec = createPrimSpec(specifier, this.peek().kind === 'name' ? this.next().value : '');
    const nameToken = this.peek();
    const name = this.expectKind('text', 'the name of a prim');
    if (parent.children.has(name)) {
      throw new UsdaSyntaxError(
        `${this.#layer.identifier}:${nameToken.line}: there are two prims called “${name}” here`,
      );
    }
    parent.children.set(name, spec);
    if (this.is('(')) {
      this.metadata({ into: spec.metadata, lists: spec.lists });
    }
    this.body(spec);
  }

  private body(spec: PrimSpec): void {
    for (const _ of this.items('{', '}')) {
      if (this.is('def') || this.is('over') || this.is('class')) {
        this.prim(spec);
      } else if (this.is('variantSet')) {
        this.variantSet(spec);
      } else if (this.is('reorder') && (this.is('nameChildren', 1) || this.is('properties', 1))) {
        // The order in which things are listed changes nothing here.
        this.at += 2;
        this.expect('=');
        this.value();
      } else {
        this.property(spec);
      }
    }
  }

  private variantSet(spec: PrimSpec): void {
    this.expect('variantSet');
    const setName = this.expectKind('text', 'the name of a variant set');
    this.expect('=');
    const set = spec.variantSets.get(setName) ?? new Map<string, PrimSpec>();
    spec.variantSets.set(setName, set);
    for (const _ of this.items('{', '}')) {
      const variant = createPrimSpec('over');
      set.set(this.expectKind('text', 'the name of a variant'), variant);
      if (this.is('(')) {
        this.metadata({ into: variant.metadata, lists: variant.lists });
      }
      this.body(variant);
    }
  }

  private typeName(): string {
    const name = this.expectKind('name', 'a type');
    if (this.is('[') && this.is(']', 1)) {
      this.at += 2;
      return `${name}[]`;
    }
    return name;
  }

  private paths(): string[] {
    if (this.take('None')) {
      return [];
    }
    if (!this.is('[')) {
      return [this.expectKind('path', 'a path')];
    }
    const found: string[] = [];
    for (const _ of this.items('[', ']')) {
      found.push(this.expectKind('path', 'a path'));
    }
    return found;
  }

  private property(spec: PrimSpec): void {
    const { line } = this.peek();
    const edit = this.listEdit();
    this.take('custom');
    if (this.is('uniform') || this.is('varying') || this.is('config')) {
      this.at++;
    }
    if (this.take('rel')) {
      const name = this.expectKind('name', 'the name of a relationship').replace(/\.default$/, '');
      const known = spec.properties.get(name);
      const relationship: RelationshipSpec =
        known?.kind === 'relationship' ? known : { kind: 'relationship', targets: undefined, metadata: new Map() };
      spec.properties.set(name, relationship);
      if (this.take('=')) {
        relationship.targets = { ...relationship.targets, [edit]: this.paths() };
      }
      if (this.is('(')) {
        this.metadata({ into: relationship.metadata });
      }
      return;
    }
    const typeName = this.typeName();
    const full = this.expectKind('name', 'the name of an attribute');
    const dot = full.lastIndexOf('.');
    const [name, suffix] = dot === -1 ? [full, 'default'] : [full.slice(0, dot), full.slice(dot + 1)];
    const known = spec.properties.get(name);
    const attribute: AttributeSpec =
      known?.kind === 'attribute'
        ? known
        : { kind: 'attribute', typeName, value: undefined, connections: undefined, metadata: new Map() };
    spec.properties.set(name, attribute);
    if (this.is('=')) {
      this.at++;
      switch (suffix) {
        case 'connect': {
          attribute.connections = { ...attribute.connections, [edit]: this.paths() };

          break;
        }
        case 'default': {
          const value = this.value();
          attribute.value = typeName === 'bool' && typeof value === 'number' ? value !== 0 : value;

          break;
        }
        case 'timeSamples': {
          for (const _ of this.items('{', '}')) {
            this.value();
            this.expect(':');
            this.value();
          }
          this.leaveOut(`the animation of “${name}” is left out`, line);

          break;
        }
        default: {
          throw new UsdaSyntaxError(`${this.#layer.identifier}:${line}: “.${suffix}” of “${name}” cannot be read`);
        }
      }
    }
    if (this.is('(')) {
      this.metadata({ into: attribute.metadata });
    }
  }
}

/**
 * Read USDA text.
 *
 * @param text - The file's text.
 * @param identifier - Rooted path of the file; relative asset paths start from its folder.
 * @returns The layer.
 * @throws UsdaSyntaxError when the text is not USDA, with the file and the line.
 */
export const readUsda = (text: string, identifier: string): Layer => {
  const header = /^\uFEFF?#usda \d+\.\d+[^\n]*/.exec(text);
  if (!header) {
    throw new UsdaSyntaxError(`${identifier}:1: a USD text file begins with “#usda 1.0”`);
  }
  const layer = createLayer(identifier);
  new UsdaReader(tokenize(text, header[0].length, identifier), layer).read();
  return layer;
};
