// @vitest-environment node
/*
 * The one-thing-at-a-time gate (Mobile UI Policy, Rule 14): no tabs and no splits under `md`.
 *
 * Tabs, splits and stacks of resizable sections are desktop arrangements. On a phone a surface shows one thing, and
 * several of one kind are a list behind the header's title pill. Every way of drawing a tab strip, a split or a
 * section stack goes through a handful of modules, so this file reads the source, the way the other
 * `*.policy.node.test.ts` gates do, and holds every file that imports one of them to a reviewed map:
 *
 * - `desktop-only`: reached only from a desktop branch; the entry names the branch;
 * - `phone-projected`: the shared `Dockview` wrapper, which hides every dock's strip under `md`;
 * - `hosted-guarded`: a pane that returns its one-model body before it renders a `Paneview` when the drawer header
 *   hosts it (`useIsPaneHeaderHosted`);
 * - `pending-<change>`: a surface that still draws tabs or splits on a phone, with the change that removes it.
 *
 * A wrapper takes its callers' reason, and the gate checks that every caller has it.
 *
 * It fails on a new import that is not in the map, on an entry whose evidence no longer holds (a lost desktop branch
 * or hosted guard), and on a stale entry: a file that no longer imports any of the modules, or a pending entry whose
 * offence is gone. A change that fixes a pending surface moves its entry to the reason it now has, or deletes it.
 *
 * Every `ToggleGroup` is reviewed too: a segmented control sets a value; one that swaps the view under it, or that
 * does not fit its row, is pending.
 *
 * The runtime half is the Rule 14 check in `apps/ui-e2e/src/mobile-ui-policy.test.ts`.
 *
 * Adding a file to a reviewed list is a reviewed change to the policy rule, not a way to quiet the gate.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const scannedRoots = ['apps/ui/app', 'apps/libs', 'packages'] as const;

/** The modules that draw a tab strip, a split or a stack of resizable sections. */
const arrangementModules: ReadonlySet<string> = new Set([
  '@taucad/ui/components/tabs',
  '#components/tabs.js',
  'dockview-react',
  'dockview-core',
  'dockview',
  '#components/panes/dockview.js',
  'allotment',
  '#components/panes/allotment.js',
  '@taucad/ui/components/resizable',
  '#components/resizable.js',
  '#paneview/paneview.jsx',
  '@taucad/workbench-panes/paneview/paneview',
]);

/** Values from those modules that draw nothing: enums and helpers a layout record or a pane size reads. */
const nonDrawingImports: ReadonlySet<string> = new Set(['Orientation', 'positionToDirection', 'LayoutPriority']);

type Reason = 'desktop-only' | 'phone-projected' | 'hosted-guarded' | `pending-${string}`;

/** A pattern that must match a file: the entry's own file unless `file` names another (repo-relative). */
type Evidence = Readonly<{ file?: string; pattern: RegExp; says: string }>;

type Entry = Readonly<{
  reason: Reason;
  why: string;
  /** For a settled reason, what keeps it true; for a pending one, the offence its change removes. */
  evidence?: Evidence;
}>;

const projectRoute = 'apps/ui/app/routes/w.$workspace.$project';

/**
 * Every importer of an arrangement module, repo-relative, with its reviewed reason. Test files are not scanned.
 */
const reviewed: ReadonlyMap<string, Entry> = new Map<string, Entry>([
  // The wrappers.
  [
    'apps/ui/app/components/panes/dockview.tsx',
    {
      reason: 'phone-projected',
      why: 'the shared Dockview wrapper: hides every dock’s tab strip under md',
      evidence: {
        pattern: /^(?![\s\S]*isTabStripKeptOnPhones)[\s\S]*\n\s+phoneHiddenTabStripClass,\n/u,
        says: 'applies the strip rule to every dock, with no opt-out',
      },
    },
  ],
  [
    'apps/ui/app/components/panes/allotment.tsx',
    { reason: 'desktop-only', why: 'the shared Allotment wrapper: every caller is desktop-only (checked below)' },
  ],
  [
    'packages/workbench-panes/src/paneview/paneview.tsx',
    { reason: 'hosted-guarded', why: 'the shared Paneview wrapper: every caller is hosted-guarded or pending' },
  ],
  // Desktop branches.
  [
    `${projectRoute}/chat-interface-desktop.tsx`,
    {
      reason: 'desktop-only',
      why: 'the desktop project layout: chat, viewer and workbench lanes',
      evidence: {
        file: `${projectRoute}/chat-interface.tsx`,
        pattern: /isMobile \? <ChatInterfaceMobile \/> : <ChatInterfaceDesktop \/>/u,
        says: 'is rendered only when not on a phone',
      },
    },
  ],
  [
    'apps/ui/app/components/layout/page.tsx',
    {
      reason: 'desktop-only',
      why: 'the app shell’s sidebar split: a phone has one pane, and the sash is inert',
      evidence: { pattern: /visible=\{!isMobile && open\}/u, says: 'shows the sidebar pane only off a phone' },
    },
  ],
  [
    'apps/ui/app/components/share/preview-workbench-layout.tsx',
    {
      reason: 'desktop-only',
      why: 'the shared pages’ viewer and workbench split, drawn only from md up; a phone mounts the phone shell',
      evidence: {
        pattern:
          /\{isMobile \? \([\s\S]*<PreviewPhoneShell\b[\s\S]*\) : compact \? \([\s\S]*\) : \([\s\S]*<Allotment\b/u,
        says: 'mounts the phone shell on a phone and splits only when not compact',
      },
    },
  ],
  // Phone-projected docks.
  [
    `${projectRoute}/chat-workbench-dockview.tsx`,
    {
      reason: 'phone-projected',
      why: 'the workbench dock: on a phone, the project page’s and the shared pages’ Editor shows one file',
      evidence: { pattern: /const isPhoneProjection = isMobile;/u, says: 'projects every profile on a phone' },
    },
  ],
  // Hosted-guarded panes.
  [
    'packages/workbench-panes/src/parameters/parameters-pane.tsx',
    { reason: 'hosted-guarded', why: 'Parameters: the shared hosted-unit pane under a hosted header' },
  ],
  [
    'packages/workbench-panes/src/model/model-pane.tsx',
    {
      reason: 'hosted-guarded',
      why: 'Model tree: the shared hosted-unit pane under a hosted header; Properties is a page of the part ⋯ menu',
    },
  ],
  [
    'packages/workbench-panes/src/motion/motion-pane.tsx',
    { reason: 'hosted-guarded', why: 'Motion: the shared hosted-unit pane under a hosted header' },
  ],
  [
    `${projectRoute}/chat-console.tsx`,
    { reason: 'hosted-guarded', why: 'Console: the shared hosted-unit pane under a hosted header' },
  ],
  [
    `${projectRoute}/chat-kernel.tsx`,
    { reason: 'hosted-guarded', why: 'Telemetry: the shared hosted-unit pane under a hosted header' },
  ],
  // Phone-projected docks.
  [
    `${projectRoute}/chat-viewer-dockview.tsx`,
    {
      reason: 'phone-projected',
      why: 'the viewer: the shared Dockview wrapper shows one group under md, the active view’s or the last one’s',
      evidence: { pattern: /isShownOnPhones=\{isViewPanel\}/u, says: 'tells the wrapper which panels are views' },
    },
  ],
]);

/** Files that may name the strip's class, Dockview's own `.dv-tabs-and-actions-container`, each with its reason. */
const reviewedStripClassFiles: ReadonlyMap<string, Reason> = new Map<string, Reason>([
  ['apps/ui/app/components/panes/dockview.tsx', 'phone-projected'],
  ['packages/workbench-panes/src/paneview/dockview-theme.ts', 'desktop-only'],
  [`${projectRoute}/chat-interface-desktop.tsx`, 'desktop-only'],
  /* A narrow desktop container's workbench drawer makes the strip its grab strip; a phone mounts the phone shell. */
  ['apps/ui/app/components/share/preview-workbench-layout.tsx', 'desktop-only'],
]);

/**
 * Every file that renders a `ToggleGroup`: `value` where it sets one value and fits its row, `hosted-guarded` where it
 * swaps the view under it only off a hosted header (under one the choice is a page of the header's ⋯), or pending
 * where it swaps the view under it or scrolls sideways on a phone.
 */
type ToggleGroupReason = 'value' | 'hosted-guarded' | `pending-${string}`;
const reviewedToggleGroups: ReadonlyMap<string, ToggleGroupReason> = new Map<string, ToggleGroupReason>([
  ['packages/ui/src/components/dropdown-menu.tsx', 'value'],
  ['packages/viewer/src/cad/section-tool-row.tsx', 'value'],
  ['apps/ui/app/components/machines/machine-controls.tsx', 'value'],
  ['apps/ui/app/components/printer/printer-viewer.tsx', 'value'],
  ['apps/ui/app/components/comments/image-markup-dialog.tsx', 'value'],
  ['apps/ui/app/components/onboarding/setup-viewer-step.tsx', 'value'],
  ['apps/ui/app/components/onboarding/setup-question-steps.tsx', 'value'],
  ['apps/ui/app/routes/loader/route.tsx', 'value'],
  ['apps/ui/app/routes/loader_.glass/route.tsx', 'value'],
  ['apps/ui/app/routes/[__debug].viewport/route.tsx', 'value'],
  [`${projectRoute}/chat-revisions.tsx`, 'value'],
  /* The PCB layer preset sets the hidden layers, one value; its segments share the row (`w-full`, `flex-1`). */
  ['packages/workbench-panes/src/model/layers-section.tsx', 'value'],
  /* The model picker's settings: one value per row. */
  ['apps/ui/app/components/chat/chat-agent-sheet.tsx', 'value'],
  /* Trace or Timeline swaps the view under it; under a hosted header it is the View page of the ⋯ menu. */
  [`${projectRoute}/chat-kernel-traces.tsx`, 'hosted-guarded'],
]);

const isSourceFile = (name: string): boolean =>
  /\.tsx?$/u.test(name) && !/\.(test|spec|stories|test-d)\.tsx?$/u.test(name) && !name.endsWith('.d.ts');

const skippedDirectories: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  'build',
  '__fixtures__',
  'test',
  'tests',
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return skippedDirectories.has(name) ? [] : sourceFiles(path);
    }
    return isSourceFile(name) ? [path] : [];
  });
}

const sources: ReadonlyMap<string, string> = new Map(
  scannedRoots.flatMap((root) =>
    sourceFiles(join(repoRoot, root)).map(
      (file) => [relative(repoRoot, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')] as const,
    ),
  ),
);

/** The arrangement modules a source imports a drawing value from (type-only and non-drawing imports left out). */
function drawingImports(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)';/gmu)) {
    const [, typeOnly, clause = '', module = ''] = match;
    if (typeOnly !== undefined || !arrangementModules.has(module)) {
      continue;
    }
    const braces = /\{([\s\S]*)\}/u.exec(clause);
    const outside = clause
      .replace(/\{[\s\S]*\}/u, '')
      .replaceAll(',', '')
      .trim();
    const named = (braces?.[1] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '' && !name.startsWith('type '))
      .map((name) => name.split(/\s+as\s+/u)[0]!);
    if (outside !== '' || named.some((name) => !nonDrawingImports.has(name))) {
      found.add(module);
    }
  }
  return [...found];
}

const importers: ReadonlyMap<string, readonly string[]> = new Map(
  [...sources]
    .map(([path, source]) => [path, drawingImports(source)] as const)
    .filter(([, modules]) => modules.length > 0),
);

/** The local components whose body renders `<tag`: the name of the last declaration above each use. */
function renderersOf(source: string, tag: string): string[] {
  const names = new Set<string>();
  for (const use of source.matchAll(new RegExp(String.raw`<${tag}\b`, 'gu'))) {
    const before = source.slice(0, use.index);
    const declarations = [...before.matchAll(/(?:function\s+(\w+)\s*\(|const\s+(\w+)\s*=\s*(?:memo\()?\()/gu)];
    const last = declarations.at(-1);
    const name = last?.[1] ?? last?.[2];
    if (name !== undefined) {
      names.add(name);
    }
  }
  return [...names];
}

/**
 * Whether a pane returns early under a hosted header before it renders its `Paneview` (or another `tag`): `const hosted
 * = useIsPaneHeaderHosted()`, then `if (hosted) { return … }` that renders no `tag`, then the `tag` renderer.
 */
function isHostedGuarded(source: string, tag = 'Paneview'): boolean {
  const hook = /const (\w+) = useIsPaneHeaderHosted\(\);/u.exec(source);
  if (hook === null) {
    return false;
  }
  const after = source.slice(hook.index);
  const guard = new RegExp(String.raw`if \(${hook[1]!}\) \{\s*return ([\s\S]*?);\s*\}`, 'u').exec(after);
  if (guard === null) {
    return false;
  }
  const renderers = renderersOf(source, tag);
  const hostedBranch = guard[1]!;
  if (hostedBranch.includes(`<${tag}`) || renderers.some((name) => hostedBranch.includes(`<${name}`))) {
    return false;
  }
  const unhostedStart = guard.index + guard[0].length;
  return renderers.some((name) => after.includes(`<${name}`, unhostedStart));
}

const sourceOf = (path: string): string => {
  const source = sources.get(path);
  expect(source, `${path} exists`).toBeDefined();
  return source!;
};

describe('one thing at a time (Mobile UI Policy, Rule 14)', () => {
  it('should find the arrangement modules’ importers', () => {
    expect(importers.size, 'the scan reads the app, apps/libs and packages').toBeGreaterThan(10);
  });

  it('should review every file that imports a tab, dock, split or section-stack module', () => {
    const unreviewed = [...importers.keys()].filter((path) => !reviewed.has(path));
    expect(unreviewed, 'a new import is reviewed: add it to `reviewed` with its reason').toEqual([]);
  });

  it('should list no file that no longer imports one', () => {
    const stale = [...reviewed.keys()].filter((path) => !importers.has(path));
    expect(stale, 'a removed import or file deletes its entry').toEqual([]);
  });

  it.each([...reviewed].filter(([, entry]) => entry.evidence !== undefined))(
    'should hold the evidence for %s',
    (path, entry) => {
      const evidence = entry.evidence!;
      const pending = entry.reason.startsWith('pending-');
      expect(
        evidence.pattern.test(sourceOf(evidence.file ?? path)),
        pending
          ? `${path} no longer ${evidence.says}: its ${entry.reason} change landed, so move the entry to its new reason`
          : `${path} no longer ${evidence.says}: it is not ${entry.reason}`,
      ).toBe(true);
    },
  );

  it('should hosted-guard every pane listed as hosted-guarded, and none listed as pending', () => {
    const paneviewCallers = [...importers]
      .filter(([, modules]) => modules.some((module) => module.includes('paneview/paneview')))
      .map(([path]) => path);
    expect(paneviewCallers.length, 'the Paneview callers are found').toBeGreaterThan(0);
    for (const path of paneviewCallers) {
      const entry = reviewed.get(path);
      const guarded = isHostedGuarded(sourceOf(path));
      if (entry?.reason === 'hosted-guarded') {
        expect(guarded, `${path} renders its Paneview only off a hosted header`).toBe(true);
      } else {
        expect(entry?.reason, `${path} is pending`).toMatch(/^pending-/u);
        expect(guarded, `${path} is now hosted-guarded: move its entry to hosted-guarded`).toBe(false);
      }
    }
  });

  it('should give each wrapper its callers’ reason', () => {
    const callersOf = (module: string): Array<Entry | undefined> =>
      [...importers].filter(([, modules]) => modules.includes(module)).map(([path]) => reviewed.get(path));
    const allotmentCallers = callersOf('#components/panes/allotment.js');
    expect(allotmentCallers.length).toBeGreaterThan(0);
    expect(allotmentCallers.map((entry) => entry?.reason)).toEqual(allotmentCallers.map(() => 'desktop-only'));
    // Inside the Dockview wrapper, the docks that render it are projected or pending.
    for (const entry of callersOf('#components/panes/dockview.js')) {
      expect(entry?.reason).toMatch(/^(phone-projected|pending-)/u);
    }
  });

  it('should keep the Dockview wrapper’s strip rule, with no site naming the strip but the reviewed ones', () => {
    const wrapper = sourceOf('apps/ui/app/components/panes/dockview.tsx');
    expect(wrapper).toContain(
      "export const phoneHiddenTabStripClass = 'max-md:[&_.dv-tabs-and-actions-container]:!hidden';",
    );
    const naming = [...sources]
      .filter(([, source]) => source.includes('dv-tabs-and-actions-container'))
      .map(([path]) => path)
      .toSorted();
    expect(naming).toEqual([...reviewedStripClassFiles.keys()].toSorted());
  });

  it('should review every ToggleGroup as a value or a pending view switch', () => {
    const rendering = [...sources]
      .filter(([, source]) => /<ToggleGroup\b/u.test(source))
      .map(([path]) => path)
      .toSorted();
    expect(rendering).toEqual([...reviewedToggleGroups.keys()].toSorted());
  });

  it.each([...reviewedToggleGroups].filter(([, reason]) => reason === 'hosted-guarded'))(
    'should render the %s ToggleGroup only off a hosted header',
    (path) => {
      expect(isHostedGuarded(sourceOf(path), 'ToggleGroup'), `${path} returns its ⋯ items under a hosted header`).toBe(
        true,
      );
    },
  );

  it('should name a change for every pending entry', () => {
    const reasons = [...reviewed.values(), ...[...reviewedToggleGroups.values()].map((reason) => ({ reason }))].map(
      (entry) => entry.reason,
    );
    for (const reason of reasons) {
      expect(reason).toMatch(/^(desktop-only|phone-projected|hosted-guarded|value|pending-pr\d+[a-z]?)$/u);
    }
    for (const path of reviewed.keys()) {
      expect(existsSync(join(repoRoot, path)), path).toBe(true);
    }
  });
});
