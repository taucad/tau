import { highlightLines, loadLanguage } from '@taucad/grammars';
import type { HighlightSegment } from '@taucad/grammars';
import { readCodeSurfaces } from '#github-page.js';
import type { CodeLine, CodeSurface } from '#github-page.js';

/*
 * Colours are painted with the CSS Custom Highlight API: ranges over GitHub's own text, with no change to its
 * elements, so React keeps ownership of the page and selecting, copying and commenting work as before.
 */

type Painted = Readonly<{ text: string; nodes: readonly Text[]; ranges: ReadonlyArray<readonly [string, Range]> }>;

const painted = new Map<Element, Painted>();

function textNodes(element: Element): Text[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    nodes.push(walker.currentNode as Text);
  }
  return nodes;
}

function highlightFor(name: string): Highlight {
  let highlight = CSS.highlights.get(name);
  if (!highlight) {
    highlight = new Highlight();
    CSS.highlights.set(name, highlight);
  }
  return highlight;
}

function erase(owner: Element): void {
  for (const [name, range] of painted.get(owner)?.ranges ?? []) {
    CSS.highlights.get(name)?.delete(range);
  }
  painted.delete(owner);
}

/** Ranges for one line. A token may span several text nodes: GitHub marks changed words with elements of their own. */
function lineRanges(nodes: readonly Text[], segments: readonly HighlightSegment[]): Array<[string, Range]> {
  const ranges: Array<[string, Range]> = [];
  let segmentStart = 0;
  for (const { text, className } of segments) {
    const segmentEnd = segmentStart + text.length;
    let nodeStart = 0;
    for (const node of className ? nodes : []) {
      const start = Math.max(segmentStart, nodeStart);
      const end = Math.min(segmentEnd, nodeStart + node.length);
      if (start < end) {
        const range = new Range();
        range.setStart(node, start - nodeStart);
        range.setEnd(node, end - nodeStart);
        ranges.push([className.split(' ')[0]!, range]);
      }
      nodeStart += node.length;
    }
    segmentStart = segmentEnd;
  }
  return ranges;
}

async function paint({ owner, language, fragments }: CodeSurface): Promise<void> {
  const shown = fragments.flat().flatMap(({ element }) => (element ? textNodes(element) : []));
  const joinLines = (lines: readonly CodeLine[]): string => lines.map(({ text }) => text).join('\n');
  const text = `${language}\n${fragments.map((lines) => joinLines(lines)).join('\n')}`;
  const previous = painted.get(owner);
  if (
    previous?.text === text &&
    previous.nodes.length === shown.length &&
    previous.nodes.every((node, index) => node === shown[index])
  ) {
    return;
  }
  const support = await loadLanguage(language);
  const ranges = fragments.flatMap((lines) => {
    const segments = highlightLines(joinLines(lines), support);
    return lines.flatMap(({ element }, index) =>
      element ? lineRanges(textNodes(element), segments[index] ?? []) : [],
    );
  });
  erase(owner);
  for (const [name, range] of ranges) {
    highlightFor(name).add(range);
  }
  painted.set(owner, { text, nodes: shown, ranges });
}

async function paintPage(): Promise<void> {
  const surfaces = readCodeSurfaces();
  const owners = new Set(surfaces.map(({ owner }) => owner));
  for (const owner of painted.keys()) {
    if (!owners.has(owner)) {
      erase(owner);
    }
  }
  await Promise.all(surfaces.map(async (surface) => paint(surface)));
}

let isScheduled = false;

/** GitHub loads diffs, draws lines and changes pages without a page load, so paint again after it settles. */
function schedule(): void {
  if (isScheduled) {
    return;
  }
  isScheduled = true;
  setTimeout(async () => {
    isScheduled = false;
    await paintPage();
  }, 100);
}

new MutationObserver(schedule).observe(document, { childList: true, characterData: true, subtree: true });
schedule();
