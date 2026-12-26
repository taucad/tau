/* eslint-disable @typescript-eslint/naming-convention -- JSX runtime export names (`Fragment`, `jsxDEV`) are fixed by their contracts. */
/**
 * The modules a SolidCraft Code model imports: `solidcraft` and its JSX runtimes, over upstream's own client. Each
 * element remembers the call that made it, so a command's error and a feature's name point at the authored line.
 */

import { createFrameClassifier, parseStackTrace, resolveSourcePath } from '@taucad/runtime/kernel';
import { authoring, createElement } from '#solidcraft.client.js';
import type { Element, Node, Source } from '#solidcraft.client.js';

/** Where each element was made. An `Error` formats its stack only when read, so unread call sites stay cheap. */
const callSites = new WeakMap<Source, Error>();

const elementAt = (type: unknown, props: Readonly<Record<string, unknown>> | undefined): Element => {
  // Upstream looks for the caller itself unless a source names a file; the name here is replaced by `locateNodes`.
  const source: Source = { fileName: 'model.tsx' };
  callSites.set(source, new Error('SolidCraft element'));
  return createElement(type, props ?? {}, undefined, source);
};

const withChildren = (
  props: Readonly<Record<string, unknown>> | undefined,
  children: readonly unknown[],
): Readonly<Record<string, unknown>> =>
  children.length === 0 ? (props ?? {}) : { ...props, children: children.length === 1 ? children[0] : children };

// The classic JSX transform's factory: children arrive as extra arguments.
const classicElement = (type: unknown, props?: Readonly<Record<string, unknown>>, ...children: unknown[]): Element =>
  elementAt(type, withChildren(props, children));

/** Upstream's functional forms (`box({ ... })`), which take the same props as their elements. */
const functionalTags = [
  'assembly',
  'box',
  'component',
  'hole',
  'linearPattern',
  'linkedDesign',
  'native',
  'op',
  'part',
  'revolute',
] as const;

const { Fragment } = authoring;

/** Exports of the `solidcraft` module. */
export const solidcraftModule: Readonly<Record<string, unknown>> = {
  ...authoring,
  ...Object.fromEntries(
    functionalTags.map((tag) => [
      tag,
      (props: Readonly<Record<string, unknown>>, ...children: unknown[]) =>
        elementAt(tag, withChildren(props, children)),
    ]),
  ),
  createElement: classicElement,
};

/** Exports of `solidcraft/jsx-runtime` and `solidcraft/jsx-dev-runtime`. */
export const solidcraftJsxRuntime = {
  Fragment,
  jsx: (type: unknown, props: Readonly<Record<string, unknown>>) => elementAt(type, props),
  jsxs: (type: unknown, props: Readonly<Record<string, unknown>>) => elementAt(type, props),
  jsxDEV: (type: unknown, props: Readonly<Record<string, unknown>>) => elementAt(type, props),
} as const;

/** The global the classic JSX transform calls (`React.createElement`) when a file names no JSX import source. */
export const solidcraftClassicJsx = { createElement: classicElement, Fragment } as const;

/**
 * Point every node at the authored line that made it, through the bundle's source map.
 * @param nodes - The rendered tree; its nodes are updated.
 * @param bundle - The bundle's source map and the URL it ran under.
 */
export function locateNodes(nodes: readonly Node[], bundle: Readonly<{ sourceMap?: string; entryUrl?: string }>): void {
  for (const node of nodes) {
    const site = node.source === undefined ? undefined : callSites.get(node.source);
    const frame = parseStackTrace(site, {
      classifyFrame: createFrameClassifier(),
      sourceMap: bundle.sourceMap,
      resolveSourcePath,
      lastEntryName: bundle.entryUrl,
    }).find(({ context }) => context === 'user');
    node.source = frame?.fileName
      ? { fileName: frame.fileName, lineNumber: frame.lineNumber, columnNumber: frame.columnNumber }
      : undefined;
    locateNodes(node.children, bundle);
  }
}
