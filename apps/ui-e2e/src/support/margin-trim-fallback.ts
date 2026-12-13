/**
 * Editor layout performance R7: Playwright's Linux WebKit has no `margin-trim`, so Tailwind 4's fallback for browsers
 * before Safari 16.4 applies there and nowhere a user runs Tau:
 *
 * ```css
 * @layer properties {
 *   @supports ((-webkit-hyphens: none) and (not (margin-trim: inline))) or … {
 *     *, ::before, ::after, ::backdrop { --tw-translate-x: 0; … }
 *   }
 * }
 * ```
 *
 * It puts every `--tw-*` initial value on every element, which makes style resolution in that WebKit about 2.5 times
 * as costly as in Safari. A WebKit row that measures style, layout or frame cost removes the rule after the page has
 * loaded, before it measures: `await target.evaluate(removeMarginTrimFallback)`. Call it after the last stylesheet has
 * loaded (a route's lazily loaded CSS included): it walks only the stylesheets present when it runs, so a stylesheet
 * that loads later brings its own copy of the rule back. Delete this module when Playwright's
 * WebKit supports `margin-trim` (`CSS.supports('margin-trim: inline')`); until then the call removes nothing in a
 * browser that does. Chromium has no `margin-trim` either, but the rule's other test (`-webkit-hyphens`) keeps it from
 * applying there, so a row that runs on both engines can call it on both.
 *
 * The function runs inside the page (`page.evaluate` takes its source), so it imports nothing and refers to nothing
 * outside itself.
 */

/** The CSSOM a stylesheet walk needs; a browser's `document.styleSheets` and `CSS` satisfy it. */
export type MarginTrimFallbackScope = Readonly<{
  styleSheets: Iterable<CSSStyleSheet>;
  supports: (condition: string) => boolean;
}>;

/**
 * Delete every `@supports` rule whose condition is Tailwind's `not (margin-trim: inline)` fallback test, at any depth
 * (Tailwind nests it in `@layer properties`), from every stylesheet the page can read. Nothing is deleted where the
 * browser supports `margin-trim`, as Safari 16.4 and later do.
 *
 * @param scope - The stylesheets and `CSS.supports`; the page's own when omitted.
 * @returns How many rules were deleted.
 */
export function removeMarginTrimFallback(scope?: MarginTrimFallbackScope): number {
  const { styleSheets, supports } = scope ?? {
    styleSheets: document.styleSheets,
    supports: (condition: string) => CSS.supports(condition),
  };
  if (supports('margin-trim: inline')) {
    return 0;
  }
  type RuleOwner = Readonly<{ cssRules: CSSRuleList; deleteRule: (index: number) => void }>;
  const fallbackTest = /not\s*\(\s*margin-trim\s*:\s*inline\s*\)/u;
  /* `CSSRule.SUPPORTS_RULE`, written out: a Node caller's CSSOM (jsdom) has no global `CSSRule`. */
  const supportsRule = 12;
  let deleted = 0;
  const walk = (owner: RuleOwner): void => {
    for (let index = owner.cssRules.length - 1; index >= 0; index -= 1) {
      const rule = owner.cssRules[index];
      // oxlint-disable-next-line @typescript-eslint/no-deprecated -- the rule's kind as a number holds across realms (jsdom's CSSOM in Node, the page's in a browser), where `instanceof` and constructor names do not.
      if (rule?.type === supportsRule && fallbackTest.test((rule as CSSSupportsRule).conditionText)) {
        owner.deleteRule(index);
        deleted += 1;
      } else if (rule && 'cssRules' in rule && 'deleteRule' in rule) {
        walk(rule as unknown as RuleOwner);
      }
    }
  };
  for (const sheet of styleSheets) {
    try {
      walk(sheet);
    } catch {
      /* A cross-origin stylesheet's rules are unreadable; Tailwind's is the app's own. */
    }
  }
  return deleted;
}
