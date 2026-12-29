/**
 * OpenSCAD's Customizer comment, `[min:step:max]`, `[a:Label, b]` or `5`, as a range, step and choices. It is strict
 * where OpenSCAD is: with anything after the `]` OpenSCAD shows no slider, so neither does this. Written from the
 * grammar in OpenSCAD's src/core/customizer/comment_parser.y and comment_lexer.l.
 */
import type { Amount } from '#document.js';

type Token = { readonly word: string } | { readonly number: number } | { readonly mark: string };

const lex = (text: string): Token[] => {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/u.exec(rest)?.[0];
    const word = /^[^( \t[\],":)]+/u.exec(rest)?.[0];
    if (/^[[\],:]/u.test(rest)) {
      tokens.push({ mark: rest[0]! });
      index++;
    } else if (rest.startsWith('"')) {
      const end = text.indexOf('"', index + 1);
      const stop = end === -1 ? text.length : end;
      tokens.push({ word: text.slice(index + 1, stop) });
      index = stop + 1;
    } else if (number && number.length >= (word?.length ?? 0)) {
      tokens.push({ number: Number(number) });
      index += number.length;
    } else if (word) {
      tokens.push({ word });
      index += word.length;
    } else {
      index++;
    }
  }
  return tokens;
};

type Parsed =
  | { readonly kind: 'plain'; readonly value: string | number }
  | { readonly kind: 'range'; readonly ends: readonly number[] }
  | { readonly kind: 'values'; readonly items: ReadonlyArray<ReadonlyArray<string | number>> };

/** Nothing when OpenSCAD finds a syntax error, and shows a parameter without a slider. */
const parse = (text: string): Parsed | undefined => {
  const tokens = lex(text);
  let index = 0;
  const isMark = (mark: string): boolean => {
    const token = tokens[index];
    return token !== undefined && 'mark' in token && token.mark === mark;
  };
  const value = (): string | number | undefined => {
    const parts: Array<string | number> = [];
    for (let token = tokens[index]; token && !('mark' in token); token = tokens[++index]) {
      parts.push('word' in token ? token.word : token.number);
    }
    if (parts.length < 2) {
      return parts[0];
    }
    return parts.some((part) => typeof part === 'string') ? parts.join(' ') : undefined;
  };
  if (!isMark('[')) {
    const plain = value();
    return plain !== undefined && index === tokens.length ? { kind: 'plain', value: plain } : undefined;
  }
  const items: Array<Array<string | number>> = [];
  do {
    index++;
    const item: Array<string | number> = [];
    for (;;) {
      const one = value();
      if (one === undefined || item.length === 3) {
        return undefined;
      }
      item.push(one);
      if (!isMark(':')) {
        break;
      }
      index++;
    }
    items.push(item);
  } while (isMark(','));
  if (!isMark(']') || index !== tokens.length - 1) {
    return undefined;
  }
  const [first] = items;
  if (items.length === 1 && first && first.length > 1 && first.every((one) => typeof one === 'number')) {
    return { kind: 'range', ends: first };
  }
  return items.some((item) => item.length > 2) ? undefined : { kind: 'values', items };
};

/**
 * What a comment beside a value says about it.
 * @param comment - The text after `//`.
 * @param value - The value it stands beside.
 * @returns Its range, step, choices or longest text.
 */
export const readCustomizer = (
  comment: string,
  value: unknown,
): Pick<Amount, 'range' | 'step' | 'choices' | 'maxLength'> => {
  const parsed = comment === '' ? undefined : parse(comment);
  if (!parsed) {
    return {};
  }
  const isNumber = typeof value === 'number';
  switch (parsed.kind) {
    case 'plain': {
      if (typeof parsed.value !== 'number') {
        return {};
      }
      return isNumber ? { step: parsed.value } : typeof value === 'string' ? { maxLength: parsed.value } : {};
    }
    case 'range': {
      const [low, middle, high] = parsed.ends;
      if (!isNumber) {
        return {};
      }
      return high === undefined ? { range: [low!, middle!] } : { range: [low!, high], step: middle! };
    }
    case 'values': {
      const [only] = parsed.items;
      if (isNumber && parsed.items.length === 1 && only?.length === 1 && typeof only[0] === 'number') {
        return { range: [0, only[0]] };
      }
      return {
        choices: parsed.items.map(([one, label]) => ({
          value: typeof value === 'string' ? String(one) : one,
          ...(label !== undefined && { label: String(label) }),
        })),
      };
    }
  }
};
