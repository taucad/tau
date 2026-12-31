import type { HighlightLanguage } from '@taucad/grammars';
import { languageForPath } from '#language.js';

/** One line of code. `element` is where it shows; a line without one only gives the parser context. */
export type CodeLine = Readonly<{ text: string; element?: Element }>;

/** Code of one language on the page. Each fragment is a run of lines that is parsed on its own. */
export type CodeSurface = Readonly<{ owner: Element; language: HighlightLanguage; fragments: CodeLine[][] }>;

const lineText = (element: Element): string => element.textContent.replace(/\n$/u, '');

/** A file page (`/blob/`). GitHub draws only the lines near the viewport, but its text area holds the whole file. */
function readFilePage(): CodeSurface[] {
  const source = document.querySelector<HTMLTextAreaElement>('#read-only-cursor-text-area');
  const language = languageForPath(decodeURIComponent(location.pathname));
  if (!source || !language) {
    return [];
  }
  const shown = new Map(
    [...document.querySelectorAll<HTMLElement>('.react-file-line[data-line-number]')].map((element) => [
      Number(element.dataset['lineNumber']),
      element,
    ]),
  );
  const lines = source.value.split(/\r?\n/u).map((text, index): CodeLine => {
    const element = shown.get(index + 1);
    // While GitHub moves between files, the lines and the text area can briefly be of different files.
    return element && lineText(element) === text ? { text, element } : { text };
  });
  return [{ owner: source, language, fragments: [lines] }];
}

/** The path a diff table is for: the current review page labels the table, the classic one its file header. */
function diffPath(table: Element): string | undefined {
  return (
    /^Diff for: (?<path>.+)$/u.exec(table.getAttribute('aria-label') ?? '')?.groups?.['path'] ??
    table.closest('.js-file')?.querySelector<HTMLElement>('.file-header[data-path]')?.dataset['path']
  );
}

/** Splits a diff table into its hunks, and each hunk into the old and the new file's lines. */
function readDiffTable(table: Element): CodeLine[][] {
  const fragments: CodeLine[][] = [];
  let before: CodeLine[] = [];
  let after: CodeLine[] = [];
  const endHunk = (): void => {
    fragments.push(before, after);
    before = [];
    after = [];
  };
  // Direct children only: a review comment inside the table can hold code of its own.
  for (const row of table.querySelectorAll(':scope > tbody > tr')) {
    if (row.querySelector(':scope > .diff-hunk-cell, :scope > .blob-code-hunk')) {
      endHunk();
      continue;
    }
    const cells = [...row.querySelectorAll(':scope > .diff-text-cell, :scope > .blob-code')];
    const isSplit = cells.length > 1 || row.querySelector(':scope > .empty-diff-line') !== null;
    for (const cell of cells) {
      const element = cell.querySelector('.diff-text-inner, .blob-code-inner');
      if (!element) {
        continue;
      }
      const text = lineText(element);
      const isDeletion = cell.matches('.blob-code-deletion, :has(> .deletion)');
      const isAddition = cell.matches('.blob-code-addition, :has(> .addition)');
      const isLeft = cell.matches('.left-side-diff-cell, [data-split-side="left"]');
      if (isDeletion || (isSplit && isLeft)) {
        before.push({ text, element });
      } else {
        after.push({ text, element });
        if (!isAddition && !isSplit) {
          before.push({ text });
        }
      }
    }
  }
  endHunk();
  return fragments;
}

/** All code on the page that GitHub left plain and Tau has a grammar for. */
export function readCodeSurfaces(): CodeSurface[] {
  const diffs = [...document.querySelectorAll('table[data-diff-anchor], table.diff-table')].flatMap((owner) => {
    const language = languageForPath(diffPath(owner) ?? '');
    return language ? [{ owner, language, fragments: readDiffTable(owner) }] : [];
  });
  return [...readFilePage(), ...diffs]
    .map((surface) => ({
      ...surface,
      fragments: surface.fragments.filter((lines) => lines.some(({ element }) => element)),
    }))
    .filter(
      ({ fragments }) =>
        // Should GitHub learn one of these formats, its colours win.
        !fragments.some((lines) => lines.some(({ element }) => element?.querySelector('[class^="pl-"]'))),
    );
}
