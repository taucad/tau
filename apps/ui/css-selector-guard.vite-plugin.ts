import { transform } from 'lightningcss';
import type { Rule, Selector, SelectorComponent, SelectorList, StyleRule } from 'lightningcss';
import type { Plugin } from 'vite';

/** One style rule of a sheet in which a `:has()` is not in the last compound of a selector. */
export type NonSubjectHasRule = {
  /** The rule's whole selector list, as written in the sheet. */
  readonly selector: string;
  /** The members of that list in which a combinator follows a `:has()`. */
  readonly offending: readonly string[];
  /** Class names in the offending members, unescaped: search the sources for them to find the author. */
  readonly classes: readonly string[];
  /** 1-based line of the rule in the sheet. */
  readonly line: number;
  /** 1-based column of the rule in its line, in UTF-16 code units. */
  readonly column: number;
};

/**
 * Vendor rules allowed to keep a non-subject `:has()`, by exact selector list. Each is compared after the same
 * minification (`canonicalMembers`), so whitespace does not matter, but any other change to the list does.
 *
 * Both come from `dockview-react/dist/styles/dockview.css` (8.5.1) and anchor on one group header's tab strip, a few
 * dozen elements, never a lane or the frame. With every Tau-authored non-subject rule deleted and these two kept, a
 * mutation in the workspace frame costs 0.12–0.15 ms in Chromium, against 4.3–4.6 ms with all of them
 * (`docs/research/app-styling-performance.md`, Finding 1; probe `synthesis/raw/synth-has2-chromium-s1.txt` of the
 * 2026-12-10 run). Re-run that probe before adding an entry or after a dockview upgrade changes one.
 */
const vendorAllowlist: readonly string[] = [
  [
    '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-pre-actions-container',
    '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-left-actions-container',
    '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-right-actions-container',
    '.dv-tabs-and-actions-container:has(.dv-tabs-container--wrap) > .dv-void-container',
  ].join(', '),
  '.dv-tabs-and-actions-container.dv-groupview-header-vertical:has(.dv-tabs-container--wrap) > .dv-scrollable',
];

/** Combinators that move from one element to another. The others join a pseudo-element to its originating element. */
const elementCombinators: ReadonlySet<string> = new Set([
  'child',
  'descendant',
  'next-sibling',
  'later-sibling',
  'deep-descendant',
  'deep',
]);

const isElementCombinator = (component: SelectorComponent): boolean =>
  component.type === 'combinator' && elementCombinators.has(component.value);

/** A selector list (`Selector[]`) as opposed to a single compound (`SelectorComponent[]`). */
const isSelectorList = (value: unknown): value is SelectorList =>
  Array.isArray(value) && value.every((member) => Array.isArray(member));

const isCompound = (value: unknown): value is Selector =>
  Array.isArray(value) && value.every((member) => typeof member === 'object' && member !== null && 'type' in member);

/**
 * Whether a complex selector holds a `:has()` that is not in its last compound, at any depth of the pseudo-classes and
 * pseudo-elements that take selectors (`:is()`, `:where()`, `:not()`, `:nth-child(… of S)`, `:host()`, …).
 *
 * @param selector - The complex selector.
 * @param subject - Whether this selector's last compound is the subject of the outermost selector.
 * @returns `true` when some `:has()` tests an element other than the one the rule styles.
 */
const hasNonSubjectHas = (selector: Selector, subject: boolean): boolean => {
  const lastCombinator = selector.findLastIndex((component) => isElementCombinator(component));
  return selector.some((component, index) => {
    const inSubject = subject && index > lastCombinator;
    if (component.type === 'pseudo-class' && component.kind === 'has') {
      // Combinators inside `:has()` are relative to the anchor and cost nothing extra; `:has()` cannot nest.
      return !inSubject;
    }
    if (component.type !== 'pseudo-class' && component.type !== 'pseudo-element') {
      return false;
    }
    return Object.values(component).some((argument) => {
      if (isSelectorList(argument)) {
        return argument.some((member) => hasNonSubjectHas(member, inSubject));
      }
      return isCompound(argument) && argument.length > 0 && hasNonSubjectHas(argument, inSubject);
    });
  });
};

/**
 * Replace each `&` with `:is(<parent list>)`, so a nested rule is checked as the selector it means. An `&` inside the
 * arguments of `:where()`, `:is()`, `:not()` and the like is replaced too.
 *
 * @param selector - A nested rule's selector; lightningcss has already made an implicit `&` explicit.
 * @param parents - The parent rule's selector list, itself resolved, or `undefined` at the top level.
 * @returns The selector with its parents spliced in.
 */
const resolveNesting = (selector: Selector, parents: SelectorList | undefined): Selector =>
  parents === undefined
    ? selector
    : selector.map((component) => {
        if (component.type === 'nesting') {
          return { type: 'pseudo-class', kind: 'is', selectors: parents };
        }
        if (component.type !== 'pseudo-class' && component.type !== 'pseudo-element') {
          return component;
        }
        const resolved = (Object.entries(component) as Array<[string, unknown]>).map(([key, argument]) => {
          if (isSelectorList(argument)) {
            return [key, argument.map((member) => resolveNesting(member, parents))];
          }
          return [key, isCompound(argument) ? resolveNesting(argument, parents) : argument];
        });
        return Object.fromEntries(resolved) as typeof component;
      });

/** The index just after the next `token` at or after `from`, or the end of `text` when there is none. */
const skipPast = (text: string, token: string, from: number): number => {
  const found = text.indexOf(token, from);
  return found === -1 ? text.length : found + token.length;
};

/** The index just after the `quote` that closes the string starting at `from`, skipping escapes, or the end of `text`. */
const skipString = (text: string, quote: string, from: number): number => {
  let index = from;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === '\\') {
      index += 2;
    } else if (character === quote) {
      return index + 1;
    } else {
      index += 1;
    }
  }
  return text.length;
};

/**
 * Walk selector text from `start`, skipping escapes, strings and comments, and call `step` with every other character,
 * its index and the bracket depth before it, until `step` returns `true`.
 *
 * @param text - The selector text.
 * @param start - Where to begin.
 * @param step - Called for each character; `true` stops the walk.
 * @returns The index the walk stopped at, or the length of `text`.
 */
const scanSelectorText = (
  text: string,
  start: number,
  step: (character: string, index: number, depth: number) => boolean,
): number => {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '"' || character === "'") {
      index = skipString(text, character, index + 1);
      continue;
    }
    if (character === '/' && text.charAt(index + 1) === '*') {
      index = skipPast(text, '*/', index + 2);
      continue;
    }
    if (step(character, index, depth)) {
      return index;
    }
    if (character === '(' || character === '[') {
      depth += 1;
    } else if (character === ')' || character === ']') {
      depth -= 1;
    }
    index += 1;
  }
  return text.length;
};

/**
 * Split a rule's prelude, starting at `start`, into its top-level selectors, stopping at the `{` that opens its body.
 * Escapes, strings, comments and brackets are skipped, so `\{`, `[data-x=","]` and `:is(a, b)` stay whole.
 *
 * @param css - The sheet.
 * @param start - Index of the rule's first character.
 * @returns The selectors as written, trimmed.
 */
const splitPrelude = (css: string, start: number): string[] => {
  const members: string[] = [];
  let memberStart = start;
  scanSelectorText(css, start, (character, index, depth) => {
    if (depth !== 0 || (character !== ',' && character !== '{')) {
      return false;
    }
    members.push(css.slice(memberStart, index).trim());
    memberStart = index + 1;
    return character === '{';
  });
  return members;
};

/** Whether a selector is one `:is()` and nothing else. */
const isWholeIs = (member: string): boolean =>
  member.startsWith(':is(') &&
  scanSelectorText(member, 3, (character, _index, depth) => character === ')' && depth === 1) === member.length - 1;

/**
 * The canonical members of a selector list: lightningcss's minified printing, split at top-level commas, with a member
 * that is one whole `:is()` replaced by its own members, because Vite's minifier folds a list into one `:is()` for
 * some targets. Whitespace, quoting and that folding do not matter; anything else does.
 *
 * @param selectorList - The selector list as written.
 * @returns The canonical members, in order.
 */
const canonicalMembers = (selectorList: string): string[] => {
  const { code } = transform({
    filename: 'selector.css',
    code: Buffer.from(`${selectorList}{color:red}`),
    minify: true,
  });
  return splitPrelude(code.toString(), 0).flatMap((member) =>
    isWholeIs(member) ? canonicalMembers(member.slice(':is('.length, -1)) : [member],
  );
};

let canonicalAllowlist: ReadonlySet<string> | undefined;

const isAllowlisted = (selectorList: string): boolean => {
  canonicalAllowlist ??= new Set(vendorAllowlist.map((entry) => canonicalMembers(entry).join(',')));
  return canonicalAllowlist.has(canonicalMembers(selectorList).join(','));
};

/** Unescaped class names anywhere in a selector, in order of appearance. */
const classNames = (value: unknown, names: Set<string>): Set<string> => {
  if (Array.isArray(value)) {
    for (const member of value) {
      classNames(member, names);
    }
  } else if (typeof value === 'object' && value !== null) {
    if ('type' in value && value.type === 'class' && 'name' in value && typeof value.name === 'string') {
      names.add(value.name);
    }
    for (const member of Object.values(value)) {
      classNames(member, names);
    }
  }
  return names;
};

/** The style rule a rule holds directly, if any: a style rule, or the one a `nesting` rule wraps. */
const styleRuleOf = (rule: Rule): StyleRule | undefined => {
  if (rule.type === 'style') {
    return rule.value;
  }
  if (rule.type === 'nesting') {
    return rule.value.style;
  }
  return undefined;
};

/** Child rules of a grouping rule (`@media`, `@supports`, `@layer`, `@container`, `@scope`, `@starting-style`, …). */
const childRulesOf = (rule: Rule): readonly Rule[] => {
  const { value } = rule as { value?: unknown };
  if (typeof value === 'object' && value !== null && 'rules' in value && Array.isArray(value.rules)) {
    return value.rules as Rule[];
  }
  return [];
};

/**
 * Find every style rule in a stylesheet in which a combinator follows a `:has()`, at any nesting depth of `:is()`,
 * `:where()`, `:not()` and the other selector-taking pseudo-classes, or through CSS nesting. Such a rule styles an
 * element other than the one its `:has()` tests, and Chromium answers a mutation anywhere under the `:has()` anchor by
 * restyling the anchor's subtree (invariant I7). Rules on the vendor allowlist are skipped.
 *
 * @param css - A whole stylesheet, as built.
 * @returns The offending rules, in source order.
 */
export const findNonSubjectHas = (css: string): NonSubjectHasRule[] => {
  const lineStarts = [0];
  for (let index = css.indexOf('\n'); index !== -1; index = css.indexOf('\n', index + 1)) {
    lineStarts.push(index + 1);
  }
  const found: NonSubjectHasRule[] = [];

  const visit = (rules: readonly Rule[], parents: SelectorList | undefined): void => {
    for (const rule of rules) {
      const style = styleRuleOf(rule);
      if (style === undefined) {
        visit(childRulesOf(rule), parents);
        continue;
      }
      const resolved = style.selectors.map((selector) => resolveNesting(selector, parents));
      const offendingIndexes = resolved.flatMap((selector, index) => (hasNonSubjectHas(selector, true) ? [index] : []));
      if (offendingIndexes.length > 0) {
        const { line, column } = style.loc;
        const members = splitPrelude(css, (lineStarts[line] ?? 0) + column - 1);
        const selector = members.join(',');
        if (!isAllowlisted(selector)) {
          const written = members.length === resolved.length;
          found.push({
            selector,
            offending: offendingIndexes.map((index) => (written ? (members[index] ?? selector) : selector)),
            classes: [
              ...classNames(
                offendingIndexes.map((index) => resolved[index]),
                new Set(),
              ),
            ],
            line: line + 1,
            column,
          });
        }
      }
      visit(style.rules ?? [], resolved);
    }
  };

  transform({
    filename: 'guarded.css',
    code: Buffer.from(css),
    visitor: {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- lightningcss's visitor key.
      StyleSheet(stylesheet) {
        visit(stylesheet.rules, undefined);
      },
    },
  });
  return found;
};

/**
 * Format the guard's failure: each offending rule with where it is and what to search for, then the fix.
 *
 * @param violations - Offending rules by emitted file name.
 * @returns The build error message.
 */
const formatViolations = (violations: ReadonlyMap<string, readonly NonSubjectHasRule[]>): string => {
  const count = [...violations.values()].reduce((total, rules) => total + rules.length, 0);
  const lines = [
    `${count} CSS rule${count === 1 ? '' : 's'} put :has() before a combinator (a non-subject :has(), invariant I7).`,
    'Chromium restyles the whole subtree under such an anchor on every DOM mutation inside it (4.3 ms per mutation in the workspace frame).',
  ];
  for (const [fileName, rules] of violations) {
    for (const rule of rules) {
      lines.push('', `  ${fileName}:${rule.line}:${rule.column}`);
      for (const member of rule.offending) {
        lines.push(`    selector: ${member}`);
      }
      if (rule.classes.length > 0) {
        lines.push(`    classes:  ${rule.classes.join('  ')}  (search the sources for these)`);
      }
    }
  }
  lines.push(
    '',
    'Fix with the first form of the S1 replacement ladder that fits (docs/research/app-styling-performance.md, "S1: No non-subject :has()"):',
    '  1. A subject :has() on the styled element; it can look at later siblings: :has(~ x), :has(~ * x). Use x ~ & for an earlier sibling.',
    '  2. A data-* attribute a React owner already knows, on the element or its group (data-*, group-data-*), when the state is not needed before hydration.',
    '  3. A subject :has() on a small box (a row, a field, a toast, one pane header) that sets a custom property its descendants read. Never a lane, the frame, a dock group, the shell, <body> or :root.',
    'Tailwind group-has-*, peer-has-*, in-[…:has(…)] and has-[…]:[&_x] all compile to this shape.',
  );
  return lines.join('\n');
};

/**
 * Fail the production client build when an emitted stylesheet holds a non-subject `:has()` (S1, invariant I7).
 *
 * It reads the built CSS, so it sees Tailwind utilities from any scanned file (tests included), raw CSS and vendor CSS
 * alike. The vendor allowlist above is the only exception. Add it to the client plugins only: worker bundles emit no
 * CSS, and the server build's CSS is the same sheet.
 *
 * @returns The Vite plugin.
 */
export const createCssSelectorGuard = (): Plugin => ({
  name: 'tau-css-selector-guard',
  apply: 'build',
  generateBundle: {
    // After Vite has emitted and minified every CSS asset.
    order: 'post',
    handler(_outputOptions, bundle) {
      if (this.environment.config.consumer !== 'client') {
        return;
      }
      const violations = new Map<string, readonly NonSubjectHasRule[]>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'asset' || !output.fileName.endsWith('.css')) {
          continue;
        }
        const css = typeof output.source === 'string' ? output.source : Buffer.from(output.source).toString('utf8');
        const rules = findNonSubjectHas(css);
        if (rules.length > 0) {
          violations.set(output.fileName, rules);
        }
      }
      if (violations.size > 0) {
        this.error(formatViolations(violations));
      }
    },
  },
});
