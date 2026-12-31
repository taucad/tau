import { resolveHighlightLanguageIdForPath } from '@taucad/grammars';
import type { HighlightLanguage } from '@taucad/grammars';

/** The formats in this repository that GitHub shows as plain text, by extension. */
const unhighlightedExtensions: Readonly<Record<string, HighlightLanguage>> = {
  cjson: 'jsonc',
  kcl: 'kcl',
  ndjson: 'jsonl',
  usda: 'usd',
};

const templateSuffix = '__tmpl__';

/**
 * The language to highlight a file as, or undefined when GitHub already highlights it.
 * A generator template (`package.json__tmpl__`) reads as the file it generates.
 */
export function languageForPath(path: string): HighlightLanguage | undefined {
  if (path.endsWith(templateSuffix)) {
    return resolveHighlightLanguageIdForPath(path.slice(0, -templateSuffix.length));
  }
  const extension = path.split('.').at(-1)?.toLowerCase() ?? '';
  return Object.hasOwn(unhighlightedExtensions, extension) ? unhighlightedExtensions[extension] : undefined;
}
