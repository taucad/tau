// @vitest-environment node
/*
 * The pane header gate (Mobile UI Policy, Rule 6a).
 *
 * Every workbench pane draws its header with `PaneHeader` (`components/ui/floating-panel.tsx`), which alone decides
 * where things go: in a phone drawer Close at the start, the title (or its capsule) in the centre, the contextual
 * actions at the end, on the pane's one surface; the desktop row elsewhere. A pane that laid out its own header is how
 * Share, Kinematics and History came to put their title at the start and Close at the end while Chat did the reverse,
 * and how Parameters came to sit on a different ground from its header.
 *
 * This file reads source, the way the other `*.policy.node.test.ts` gates do, and fails on:
 *
 * - a phone surface (`mobilePanelIds`) that the phone workbench does not render through a `PaneHeader`: wrapped in
 *   `MobilePane`, or its own panel listed in `ownHeaderPanels` with a `<PaneHeader` in the listed file. A surface added
 *   to `mobilePanelIds` without either fails here;
 * - the header's parts being exported again (`FloatingPanelContentHeader`, `FloatingPanelContentTitle`,
 *   `FloatingPanelClose`), which is what let a pane compose its own row;
 * - a file other than the reviewed ones naming the header's slot, the sheet's grab strip or the drawer bar's height,
 *   which is what a hand-built pane header in a drawer needs;
 * - a surface override on the workbench drawer that depends on which pane is shown;
 * - a drawer bar whose sides are not held at one width, which put a title beside a wide end off the centre line;
 * - Files or Parameters putting more than ⋯ (and the filter toggle) in the drawer bar's end.
 *
 * Adding a file to a reviewed list is a reviewed change to the policy rule, not a way to quiet the gate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mobilePanelIds } from '@taucad/ui-core/constants/editor.constants';
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';

const appRoot = import.meta.dirname;
const projectRoute = join(appRoot, 'routes', 'w.$workspace.$project');
const floatingPanelFile = join(appRoot, 'components', 'ui', 'floating-panel.tsx');
const mobileHostFile = join(projectRoute, 'chat-interface-mobile.tsx');
const parametersPaneFile = join(
  appRoot,
  '..',
  '..',
  '..',
  'packages',
  'workbench-panes',
  'src',
  'parameters',
  'parameters-pane.tsx',
);

/** Surfaces with no pane in the drawer: the viewer behind it is the Model. */
const headerlessSurfaces: readonly MobilePanelId[] = ['viewer'];

/**
 * Surfaces whose own panel draws the header, and the file that renders its `PaneHeader`. Every other surface is
 * wrapped in the host's `MobilePane`, which renders one.
 */
const ownHeaderPanels: Readonly<Partial<Record<MobilePanelId, string>>> = {
  chat: 'chat-title-bar.tsx',
  files: 'chat-editor-file-tree.tsx',
  parameters: 'chat-parameters.tsx',
  editor: 'chat-editor-layout.tsx',
  details: 'chat-details.tsx',
  converter: 'chat-converter.tsx',
  revisions: 'chat-revisions.tsx',
};

/** What only the pane header itself may name; a hand-built header in a drawer needs at least one. */
const headerOnlyTokens: readonly string[] = [
  'floating-panel-content-header',
  'drawerGrabStrip',
  'data-drawer-grab-strip',
  '--drawer-ruled-bar-height',
  '--drawer-bar-height',
];

/**
 * Files that may name a header-only token, each for the reason beside it. Paths are relative to `apps/ui/app`.
 */
const reviewedTokenFiles: ReadonlyMap<string, string> = new Map([
  ['components/ui/floating-panel.tsx', 'the pane header itself'],
  [
    'routes/w.$workspace.$project/workspace-frame.tsx',
    'the chat lane frame drawn before any pane loads: an empty bar of the same height, no title and no controls',
  ],
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return name === 'node_modules' ? [] : sourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !/\.(test|spec|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The body of each `case '<id>':` of the host's `MobileSurface` switch. */
function surfaceCases(source: string): Map<string, string> {
  const start = source.indexOf('function MobileSurface(');
  const end = source.indexOf('\n}\n', start);
  expect(start, 'MobileSurface is in the phone host').toBeGreaterThan(-1);
  const body = source.slice(start, end);
  const cases = new Map<string, string>();
  const pattern = /case '([a-z-]+)': {/g;
  const matches = [...body.matchAll(pattern)];
  for (const [index, match] of matches.entries()) {
    cases.set(match[1]!, body.slice(match.index, matches[index + 1]?.index ?? body.length));
  }
  return cases;
}

describe('pane header policy (Mobile UI Policy, Rule 6a)', () => {
  const hostSource = readFileSync(mobileHostFile, 'utf8');
  const cases = surfaceCases(hostSource);

  it.each(mobilePanelIds.filter((id) => !headerlessSurfaces.includes(id)))(
    'should draw the %s surface’s header with PaneHeader',
    (id) => {
      const surface = cases.get(id);
      expect(surface, `MobileSurface has a case for '${id}'`).toBeDefined();
      const ownPanel = ownHeaderPanels[id];
      if (ownPanel === undefined) {
        // The Terminal is rendered by the host through its portal, in a `MobilePane` too.
        const wrapped = surface!.includes('<MobilePane id={id}>') || hostSource.includes(`<MobilePane id='${id}'`);
        expect(wrapped, `'${id}' is wrapped in MobilePane, or its own panel is listed in ownHeaderPanels`).toBe(true);
        return;
      }
      expect(surface, `'${id}' draws its own header, so the host does not wrap it in a second one`).not.toContain(
        '<MobilePane',
      );
      expect(readFileSync(join(projectRoute, ownPanel), 'utf8'), `${ownPanel} renders a PaneHeader`).toContain(
        '<PaneHeader',
      );
    },
  );

  it('should list no panel whose surface is gone', () => {
    const known = new Set<string>(mobilePanelIds);
    expect(Object.keys(ownHeaderPanels).filter((id) => !known.has(id))).toEqual([]);
    expect(headerlessSurfaces.filter((id) => !known.has(id))).toEqual([]);
  });

  it('should render a PaneHeader in MobilePane, the wrapper of every other surface', () => {
    const start = hostSource.indexOf('function MobilePane(');
    const wrapper = hostSource.slice(start, hostSource.indexOf('\n}\n', start));
    expect(wrapper).toContain('<PaneHeader title={title} />');
  });

  it('should export the header whole, never its parts', () => {
    const source = readFileSync(floatingPanelFile, 'utf8');
    const exported = source.slice(source.lastIndexOf('\nexport {'));
    expect(exported).toContain('PaneHeader,');
    for (const part of ['FloatingPanelContentHeader,', 'FloatingPanelContentTitle,', 'FloatingPanelClose,']) {
      expect(exported, `${part} stays private to the pane header`).not.toContain(part);
    }
  });

  it('should keep the header’s slot, grab strip and bar height to the reviewed files', () => {
    const offenders = sourceFiles(appRoot).flatMap((file) => {
      const path = relative(appRoot, file).replaceAll('\\', '/');
      if (reviewedTokenFiles.has(path)) {
        return [];
      }
      const source = readFileSync(file, 'utf8');
      return headerOnlyTokens.filter((token) => source.includes(token)).map((token) => `${path}: ${token}`);
    });
    expect(offenders).toEqual([]);
  });

  it('should centre the drawer bar’s title by design: both sides take the wider side’s width', () => {
    const source = readFileSync(floatingPanelFile, 'utf8');
    expect(source).toContain('useSymmetricSides(headerRef, isDrawerBar);');
    expect(source, 'both sides take the shared width').toContain(
      '[data-slot=header-bar-start], :scope > * > [data-slot=header-bar-end]',
    );
  });

  it('should keep a pane’s drawer bar end to ⋯ and the filter toggle: several actions fold behind ⋯', () => {
    // Files hands its actions over as menu items, which the drawer bar folds behind ⋯.
    const files = readFileSync(join(projectRoute, 'chat-editor-file-tree.tsx'), 'utf8');
    expect(files).toMatch(/<PaneHeader[^>]*\smenu=\{/su);
    // Parameters hands one ⋯ to the header's end slot, with Reset inside it.
    const parameters = readFileSync(parametersPaneFile, 'utf8');
    const start = parameters.indexOf('function HostedEntryActions(');
    const hosted = parameters.slice(start, parameters.indexOf('\n}\n', start));
    expect(hosted.match(/<(?:Pane)?Button\b/gu) ?? [], 'one control in the end slot').toHaveLength(1);
    expect(hosted).toContain("aria-label='More parameter actions'");
    expect(hosted).toMatch(/<DropdownMenuItem[^>]*onSelect=\{handleReset\}/u);
  });

  it('should give the workbench drawer one surface, whichever pane it shows', () => {
    const surfaceOverrides = hostSource.match(/has-\[[^\]]*]]?:\[--drawer-surface:[^\]]*]/g) ?? [];
    expect(surfaceOverrides, 'no pane swaps the drawer surface for a ground of its own').toEqual([]);
    expect(hostSource).toContain('[--background:var(--drawer-surface)] [--sidebar-background:var(--drawer-surface)]');
  });
});
