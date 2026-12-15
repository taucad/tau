/**
 * The tokens a regular grammar cannot express: nested block comments, template list delimiters,
 * WESL conditional attributes, and the classification of identifiers.
 *
 * Template list discovery follows the algorithm of the WGSL specification
 * (https://www.w3.org/TR/WGSL/#template-lists-sec); it and the nested comment scan are adapted from
 * gpuweb/gpuweb `wgsl/index.bs` and `wgsl/grammar/src/scanner.c` at commit
 * e868a14cc11c83fed872cbae9fefbe1b0a13560a (W3C Software and Document License; GPU for the Web
 * 3-Clause BSD License). The reserved words are `wgsl/wgsl.reserved.plain` of the same commit.
 */
import { ExternalTokenizer } from '@lezer/lr';
import type { InputStream, Stack } from '@lezer/lr';
import {
  BlockComment,
  Dialect_wesl as weslDialect,
  TemplateEnd,
  TemplateStart,
  builtinType,
  conditionStart,
  elseAttribute,
  invalidName,
  moduleAttributeStart,
} from '#wgsl/wgsl.parser.terms.js';

/** Code units the tokenizers compare against. */
const code = {
  tab: 9,
  carriageReturn: 13,
  space: 32,
  bang: 33,
  ampersand: 38,
  parenOpen: 40,
  parenClose: 41,
  star: 42,
  dot: 46,
  slash: 47,
  zero: 48,
  nine: 57,
  colon: 58,
  semicolon: 59,
  less: 60,
  equals: 61,
  greater: 62,
  at: 64,
  upperA: 65,
  upperZ: 90,
  bracketOpen: 91,
  bracketClose: 93,
  underscore: 95,
  lowerA: 97,
  lowerZ: 122,
  braceOpen: 123,
  pipe: 124,
  nextLine: 0x85,
  firstNonAsciiLetter: 0xa1,
  leftToRightMark: 0x20_0e,
  rightToLeftMark: 0x20_0f,
  lineSeparator: 0x20_28,
  paragraphSeparator: 0x20_29,
} as const;

/**
 * How far template list discovery reads past a `<`. The specification sets no bound; this one keeps
 * a keystroke from rescanning a whole file, and no realistic template list is this long.
 */
const templateScanLimit = 4096;

/** The specification's blankspace: Pattern_White_Space. */
const isBlank = (char: number): boolean =>
  (char >= code.tab && char <= code.carriageReturn) ||
  char === code.space ||
  char === code.nextLine ||
  char === code.leftToRightMark ||
  char === code.rightToLeftMark ||
  char === code.lineSeparator ||
  char === code.paragraphSeparator;

const isLineBreak = (char: number): boolean =>
  (char > code.tab && char <= code.carriageReturn) ||
  char === code.nextLine ||
  char === code.lineSeparator ||
  char === code.paragraphSeparator;

const isDigit = (char: number): boolean => char >= code.zero && char <= code.nine;

const isAsciiLetter = (char: number): boolean =>
  (char >= code.lowerA && char <= code.lowerZ) || (char >= code.upperA && char <= code.upperZ);

/** The grammar's identifier characters: a superset of XID_Continue that holds no blankspace. */
const isIdentifierChar = (char: number): boolean =>
  isAsciiLetter(char) ||
  isDigit(char) ||
  char === code.underscore ||
  (char >= code.firstNonAsciiLetter && !isBlank(char));

/** The offset after a block comment that opens at `offset`, or after the input when it never closes. */
function skipBlockComment(input: InputStream, offset: number): number {
  let depth = 1;
  let at = offset + 2;
  while (depth > 0) {
    const char = input.peek(at);
    if (char < 0) {
      break;
    }
    if (char === code.slash && input.peek(at + 1) === code.star) {
      depth++;
      at += 2;
    } else if (char === code.star && input.peek(at + 1) === code.slash) {
      depth--;
      at += 2;
    } else {
      at++;
    }
  }
  return at;
}

/** The offset after any blankspace and comments at `offset`. */
function skipTrivia(input: InputStream, offset: number): number {
  let at = offset;
  for (;;) {
    const char = input.peek(at);
    if (isBlank(char)) {
      at++;
    } else if (char === code.slash && input.peek(at + 1) === code.star) {
      at = skipBlockComment(input, at);
    } else if (char === code.slash && input.peek(at + 1) === code.slash) {
      at += 2;
      for (let next = input.peek(at); next >= 0 && !isLineBreak(next); next = input.peek(at)) {
        at++;
      }
    } else {
      return at;
    }
  }
}

/**
 * The state of template list discovery: the nesting depth of each unclosed candidate, the current
 * depth, and whether `::` is a path separator.
 */
type Discovery = { readonly pending: number[]; depth: number; readonly wesl: boolean };

const rejected = -1;
const accepted = -2;

/** Drop the candidates of the current nesting depth: they cannot close past this point. */
function dropCandidates(state: Discovery): void {
  while (state.pending.length > 0 && state.pending.at(-1)! >= state.depth) {
    state.pending.pop();
  }
}

/** The offset after a numeric literal, whose letters (`1f`, `0x1p3`) must not read as an identifier. */
function skipLiteral(input: InputStream, offset: number): number {
  let at = offset + 1;
  while (isIdentifierChar(input.peek(at)) || input.peek(at) === code.dot) {
    at++;
  }
  return at;
}

/** The offset after an identifier and, when a `<` follows it, after that candidate, which is recorded. */
function skipName(input: InputStream, offset: number, state: Discovery): number {
  let at = offset + 1;
  while (isIdentifierChar(input.peek(at))) {
    at++;
  }
  at = skipTrivia(input, at);
  if (input.peek(at) !== code.less) {
    return at;
  }
  const after = input.peek(at + 1);
  if (after === code.less || after === code.equals) {
    // `<<` or `<=`: no template parameter starts with `<` or `=`.
    return at + 2;
  }
  state.pending.push(state.depth);
  return at + 1;
}

/** At `>`: close the innermost candidate when it opened at this depth, else step over `>` or `>=`. */
function closeCandidate(at: number, next: number, state: Discovery): number {
  if (state.pending.at(-1) !== state.depth) {
    return at + (next === code.equals ? 2 : 1);
  }
  state.pending.pop();
  return state.pending.length === 0 ? accepted : at + 1;
}

/** At `&&` or `||`: `a < b || c > d` is two comparisons, so the candidates of this depth are dropped. */
function shortCircuit(at: number, state: Discovery): number {
  dropCandidates(state);
  return at + 2;
}

/**
 * One step of discovery at a code point that starts no literal and no identifier: the next offset,
 * or `accepted` when the first candidate closes, or `rejected` when no template list can hold it.
 */
function stepPunctuation(input: InputStream, at: number, state: Discovery): number {
  const char = input.peek(at);
  const next = input.peek(at + 1);
  switch (char) {
    case code.greater: {
      return closeCandidate(at, next, state);
    }
    case code.parenOpen:
    case code.bracketOpen: {
      state.depth++;
      return at + 1;
    }
    case code.parenClose:
    case code.bracketClose: {
      dropCandidates(state);
      state.depth = Math.max(0, state.depth - 1);
      return at + 1;
    }
    case code.bang: {
      return at + (next === code.equals ? 2 : 1);
    }
    case code.equals: {
      // `==` is a comparison; a lone `=` is an assignment, which no expression holds.
      return next === code.equals ? at + 2 : rejected;
    }
    case code.colon: {
      // `::` is a WESL path separator, as in `array<tau::Material, 4>`.
      return state.wesl && next === code.colon ? at + 2 : rejected;
    }
    case code.semicolon:
    case code.braceOpen:
    case -1: {
      return rejected;
    }
    case code.ampersand:
    case code.pipe: {
      return next === char ? shortCircuit(at, state) : at + 1;
    }
    default: {
      return at + 1;
    }
  }
}

/**
 * Whether the `<` at the input position starts a template list: the specification's template list
 * discovery, run from this candidate until it is closed or rejected. Candidates to its left cannot
 * change the answer, because every step that drops them drops this one too.
 */
function startsTemplateList(input: InputStream, wesl: boolean): boolean {
  const first = input.peek(1);
  if (first === code.less || first === code.equals) {
    return false;
  }
  // The first candidate is the `<` being classified.
  const state: Discovery = { pending: [0], depth: 0, wesl };
  let at = 1;
  while (at >= 0 && at < templateScanLimit && state.pending.length > 0) {
    at = skipTrivia(input, at);
    const char = input.peek(at);
    if (isDigit(char) || (char === code.dot && isDigit(input.peek(at + 1)))) {
      at = skipLiteral(input, at);
    } else if (isIdentifierChar(char)) {
      at = skipName(input, at, state);
    } else {
      at = stepPunctuation(input, at, state);
    }
  }
  return at === accepted;
}

/** A block comment, which nests: `/* a /* b *\/ c *\/` is one comment. An unclosed one runs to the end. */
export const blockComment = new ExternalTokenizer((input) => {
  if (input.next === code.slash && input.peek(1) === code.star) {
    input.acceptToken(BlockComment, skipBlockComment(input, 0));
  }
});

/** The WESL conditional attribute at `@`, if one starts here: `@if`, `@elif`, `@else` or `@!`. */
function weslAttribute(input: InputStream, stack: Stack): void {
  let at = 1;
  while (isBlank(input.peek(at))) {
    at++;
  }
  if (input.peek(at) === code.bang) {
    if (stack.canShift(moduleAttributeStart)) {
      input.acceptToken(moduleAttributeStart, at + 1);
    }
    return;
  }
  let word = '';
  for (let char = input.peek(at); isIdentifierChar(char) && word.length < 5; char = input.peek(at)) {
    word += String.fromCodePoint(char);
    at++;
  }
  if ((word === 'if' || word === 'elif') && stack.canShift(conditionStart)) {
    input.acceptToken(conditionStart, at);
  } else if (word === 'else' && stack.canShift(elseAttribute)) {
    input.acceptToken(elseAttribute, at);
  }
}

/**
 * Tokens that depend on the parse: `<` and `>` as template list delimiters where the parser can
 * take one, and the WESL attributes that exist only in that dialect.
 */
export const contextTokens = new ExternalTokenizer(
  (input, stack) => {
    const { next } = input;
    if (next === code.less) {
      if (stack.canShift(TemplateStart) && startsTemplateList(input, stack.dialectEnabled(weslDialect))) {
        input.acceptToken(TemplateStart, 1);
      }
    } else if (next === code.greater) {
      // Inside a template list the parser can only take a closing delimiter at the list's own
      // nesting depth, which is where discovery closes it.
      if (stack.canShift(TemplateEnd)) {
        input.acceptToken(TemplateEnd, 1);
      }
    } else if (next === code.at && stack.dialectEnabled(weslDialect)) {
      weslAttribute(input, stack);
    }
  },
  { contextual: true },
);

const vectorSizes = ['2', '3', '4'];
const matrixShapes = vectorSizes.flatMap((columns) => vectorSizes.map((rows) => `mat${columns}x${rows}`));

/** Predeclared types, type generators and their aliases (specification § 6.9 and the vector and matrix alias tables). */
const builtinTypes = new Set([
  ...'bool f16 f32 i32 u32 array atomic ptr sampler sampler_comparison'.split(' '),
  ...'texture_1d texture_2d texture_2d_array texture_3d texture_cube texture_cube_array'.split(' '),
  ...'texture_multisampled_2d texture_depth_multisampled_2d texture_external'.split(' '),
  ...'texture_storage_1d texture_storage_2d texture_storage_2d_array texture_storage_3d'.split(' '),
  ...'texture_depth_2d texture_depth_2d_array texture_depth_cube texture_depth_cube_array'.split(' '),
  ...vectorSizes.flatMap((size) => ['', 'i', 'u', 'f', 'h'].map((suffix) => `vec${size}${suffix}`)),
  ...matrixShapes.flatMap((shape) => ['', 'f', 'h'].map((suffix) => shape + suffix)),
]);

/** The specification's reserved words (`wgsl/wgsl.reserved.plain`). */
const reservedWords = new Set(
  [
    'NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch',
    'class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast',
    'consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum',
    'explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto',
    'groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match',
    'mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent',
    'noncoherent noperspective null nullptr of operator package packoffset partition pass patch pixelfragment',
    'precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast',
    'require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std',
    'subroutine super target template this thread_local throw trait try type typedef typeid typename typeof',
    'union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield',
  ].flatMap((line) => line.split(' ')),
);

/** Reserved words the `wesl` dialect gives a meaning; the grammar reads them as keywords there. */
const weslKeywords = new Set(['as', 'import', 'package', 'public', 'super']);

const nonAscii = /[\u0080-\u{10FFFF}]/u;
const identifierPattern = /^[_\p{XID_Start}]\p{XID_Continue}*$/u;

/**
 * Classify an identifier token: a predeclared type name, a name WGSL does not allow (a reserved
 * word, a `__` prefix, or code points outside XID_Start and XID_Continue), or an ordinary identifier.
 */
export function specializeIdentifier(value: string, stack: Stack): number {
  if (builtinTypes.has(value)) {
    return builtinType;
  }
  if (reservedWords.has(value)) {
    return weslKeywords.has(value) && stack.dialectEnabled(weslDialect) ? -1 : invalidName;
  }
  if (value.startsWith('__') || (nonAscii.test(value) && !identifierPattern.test(value))) {
    return invalidName;
  }
  return -1;
}
