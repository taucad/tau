// oxlint-disable-next-line typescript/triple-slash-reference -- `remark-parse` declares `Data['micromarkExtensions']` by augmenting `unified`; a workspace consumer (chat-surfaces, ui) compiles this file from source without loading `remark-parse`, and the reference gives it the augmentation.
/// <reference types="remark-parse" />
import { createMathPlugin } from '@streamdown/math';
import type { MathPlugin } from '@streamdown/math';
import type { Data, Processor } from 'unified';

type MicromarkExtension = NonNullable<Data['micromarkExtensions']>[number];
type Construct = Extract<NonNullable<NonNullable<MicromarkExtension['text']>[number]>, { tokenize: unknown }>;
type Tokenizer = Construct['tokenize'];
type TokenizeContext = ThisParameterType<Tokenizer>;
type Effects = Parameters<Tokenizer>[0];
type State = Parameters<Tokenizer>[1];
type Code = Parameters<State>[0];

const dollarSign = 36;
const digitZero = 48;
const digitNine = 57;
const space = 32;
const noBreakSpace = 160;

/** Micromark codes below zero are line endings, tabs and virtual spaces. */
function isWhitespace(code: Code): boolean {
  return code !== null && (code < 0 || code === space || code === noBreakSpace);
}

function isDigit(code: Code): boolean {
  return code !== null && code >= digitZero && code <= digitNine;
}

/**
 * Lookahead from a lone `$`: succeeds when `remark-math` would open inline math here and the math
 * reads as math, by Pandoc's `tex_math_dollars` rules. The opening `$` must have a non-space
 * character right after it; the `$` that `remark-math` would close on (the next lone `$`) must have a
 * non-space character right before it and must not be followed by a digit. `$$` runs are left to
 * `remark-math`, as are dollars it would never pair.
 */
const readsAsMath: Construct = {
  name: 'tauDollarReadsAsMath',
  partial: true,
  tokenize(effects: Effects, ok: State, nok: State): State {
    let before: Code = null;
    let runSize = 0;

    const open: State = (code) => {
      effects.enter('data');
      effects.consume(code);
      return afterOpen;
    };

    const afterOpen: State = (code) => {
      if (code === dollarSign) {
        return ok(code);
      }

      if (code === null || isWhitespace(code)) {
        return nok(code);
      }

      return inside(code);
    };

    const inside: State = (code) => {
      if (code === null) {
        return ok(code);
      }

      if (code === dollarSign) {
        runSize = 0;
        return closingRun(code);
      }

      before = code;
      effects.consume(code);
      return inside;
    };

    const closingRun: State = (code) => {
      if (code === dollarSign) {
        runSize += 1;
        effects.consume(code);
        return closingRun;
      }

      if (runSize !== 1) {
        before = dollarSign;
        return inside(code);
      }

      return isWhitespace(before) || isDigit(code) ? nok(code) : ok(code);
    };

    return open;
  },
};

/**
 * Text construct tried before `remark-math` on every lone `$`: when the dollar would not read as
 * math (a price such as `$5 for the batch plus $10–25 shipping`), it is taken as plain text, so
 * `remark-math` never pairs it with a later dollar.
 */
const literalDollar: Construct = {
  name: 'tauLiteralDollar',
  previous(this: TokenizeContext, code: Code): boolean {
    return code !== dollarSign || this.events.at(-1)?.[1].type === 'characterEscape';
  },
  tokenize(effects: Effects, ok: State, nok: State): State {
    const asText: State = (code) => {
      effects.enter('data');
      effects.consume(code);
      effects.exit('data');
      return ok;
    };

    return (code) => effects.check(readsAsMath, nok, asText)(code);
  },
};

const literalDollarExtension: MicromarkExtension = { text: { [dollarSign]: literalDollar } };

/**
 * Remark plugin that keeps currency out of single-dollar inline math. It must run after
 * `remark-math`: micromark tries constructs registered later first.
 */
export function remarkLiteralDollars(this: Processor): void {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(literalDollarExtension);
}

const katexMath = createMathPlugin({ singleDollarTextMath: true });

/**
 * Streamdown math plugin for Tau's Markdown. Single-dollar inline math stays on (the agent host
 * rewrites `\(…\)` to `$…$`), with prices kept as text by {@link remarkLiteralDollars}.
 */
export const markdownMathPlugin: MathPlugin = {
  ...katexMath,
  remarkPlugin: { plugins: [katexMath.remarkPlugin, remarkLiteralDollars] },
};
