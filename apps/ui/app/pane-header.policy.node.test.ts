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
 * - a phone drawer bar that is not a `DrawerGrabStrip`, or a header control that opts out of its drag (`data-vaul-no-drag`,
 *   a stopped press), which narrowed the header drag to the grabber alone;
 * - a surface override on the workbench drawer that depends on which pane is shown;
 * - a drawer bar whose sides are not held at one width, which put a title beside a wide end off the centre line;
 * - Files or Parameters putting more than ⋯ (and the filter toggle) in the drawer bar’s end;
 * - a flagged or debug pane (Telemetry, Console, Print, Browser, Jobs, Terminal) drawn other than through
 *   `MobilePane`, or a body under `MobilePane` handing actions to the header other than through `PaneHeaderMenuFill`
 *   behind `useIsPaneHeaderHosted`, which is how Console came to keep a toolbar of its own under the header;
 * - a dock that draws tabs or splits on a phone: the shared `Dockview` wrapper hides every tab strip under `md`, only
 *   no dock keeps its strip there, the phone Editor names its shown file in a title capsule, and its
 *   dock draws no utility tab, launcher or split there;
 * - a sheet header (`DrawerBar`) that holds a Close anywhere but its `start` slot, which is how the project sheet came
 *   to keep its name at the start and Close at the end after every pane had moved, and a phone sheet listed in
 *   `closeAtStartSheets` whose header no longer lays out through `DrawerBar`'s slots.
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
const dockviewWrapperFile = join(appRoot, 'components', 'panes', 'dockview.tsx');
const workbenchDockFile = join(projectRoute, 'chat-workbench-dockview.tsx');
const mobileHostFile = join(projectRoute, 'chat-interface-mobile.tsx');
/** The phone shell both the project page and the shared pages mount: it owns `MobilePane` and the drawer. */
const mobileShellFile = join(projectRoute, 'mobile-workbench-shell.tsx');
/** The shared pages' surface profile: the read-only bodies their phone shell shows. */
const sharedProfileFile = join(appRoot, 'components', 'share', 'shared-surface-profile.tsx');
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

/**
 * The panes a person reaches only behind a feature flag, debug mode or the desktop app, each with the file that draws
 * its body. Each is drawn on a phone through `MobilePane`, whose `PaneHeader` they share with every other surface.
 * Paths are relative to `apps/ui/app`.
 */
const flaggedPaneBodies: ReadonlyArray<readonly [MobilePanelId, string]> = [
  ['kernel', 'routes/w.$workspace.$project/chat-kernel.tsx'],
  ['console', 'routes/w.$workspace.$project/chat-console.tsx'],
  ['print', 'routes/w.$workspace.$project/chat-print.tsx'],
  ['browser', 'components/browser/browser-pane.tsx'],
  ['jobs', 'routes/w.$workspace.$project/chat-jobs.tsx'],
  ['terminal', 'components/terminal/terminal-pane.tsx'],
];

/**
 * Bodies under `MobilePane` that have pane actions, which they hand to the drawer bar's ⋯ (`PaneHeaderMenuFill`) while
 * the header hosts them, in place of a toolbar under the header. Paths are relative to `apps/ui/app`.
 */
const hostedMenuBodies: readonly string[] = [
  'routes/w.$workspace.$project/chat-console.tsx',
  'routes/w.$workspace.$project/chat-kernel-traces.tsx',
];

/** What only the pane header itself may name; a hand-built header in a drawer needs at least one. */
const headerOnlyTokens: readonly string[] = [
  'floating-panel-content-header',
  'DrawerGrabStrip',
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

/**
 * Phone sheets that are plain drawers, not workbench panes, and draw their header with `DrawerBar`'s `start` and `end`
 * slots: Close at the start, the title centred. Paths are relative to `apps/ui/app`.
 */
const closeAtStartSheets: readonly string[] = [
  'routes/w.$workspace.$project/mobile-project-top-bar.tsx',
  'routes/w.$workspace.$project/chat-interface-nav.tsx',
  'routes/w.$workspace.$project/chat-tasks-sheet.tsx',
  'components/chat/chat-agent-sheet.tsx',
];

/** What marks a Close control in a sheet header's source. */
const closeMarkers: readonly RegExp[] = [/<CloseIcon\b/, /aria-label=["'`{]*Close\b/];

/** Each `<DrawerBar …>…</DrawerBar>` element in a source file, whole. */
function drawerBars(source: string): string[] {
  const bars: string[] = [];
  let from = source.indexOf('<DrawerBar');
  while (from !== -1) {
    const end = source.indexOf('</DrawerBar>', from);
    expect(end, 'every DrawerBar in the app has children and a closing tag').toBeGreaterThan(from);
    bars.push(source.slice(from, end));
    from = source.indexOf('<DrawerBar', end);
  }
  return bars;
}

/** The first index of a Close marker in a sheet header, or -1. */
function firstClose(bar: string): number {
  const indices = closeMarkers.map((marker) => bar.search(marker)).filter((index) => index !== -1);
  return indices.length === 0 ? -1 : Math.min(...indices);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return name === 'node_modules' ? [] : sourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !/\.(test|spec|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The body of each `case '<id>':` of a profile's surface switch (the host's `MobileSurface` by default). */
function surfaceCases(source: string, component = 'MobileSurface'): Map<string, string> {
  const start = source.indexOf(`function ${component}(`);
  const end = source.indexOf('\n}\n', start);
  expect(start, `${component} is in its profile's file`).toBeGreaterThan(-1);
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
  const shellSource = readFileSync(mobileShellFile, 'utf8');
  const cases = surfaceCases(hostSource);
  const sharedProfileSource = readFileSync(sharedProfileFile, 'utf8');
  const sharedCases = surfaceCases(sharedProfileSource, 'SharedSurface');
  /** Each lazily loaded body of the shared profile and the project route file it comes from. */
  const sharedBodyFiles = new Map(
    [
      ...sharedProfileSource.matchAll(
        /const (\w+) = lazyCode\(async \(\) => {\s*const module = await import\('#routes\/w\.\$workspace\.\$project\/([\w-]+)\.js'\);/g,
      ),
    ].map((match) => [match[1]!, `${match[2]!}.tsx`] as const),
  );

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

  it('should offer on the shared pages exactly the surfaces SharedSurface renders', () => {
    const start = sharedProfileSource.indexOf('export const sharedSurfaceIds');
    expect(start, 'the shared profile lists its surfaces').toBeGreaterThan(-1);
    const list = sharedProfileSource.slice(start, sharedProfileSource.indexOf(']);', start));
    const offered = [...list.matchAll(/'([a-z-]+)'/g)].map((match) => match[1]!);
    expect(offered.toSorted()).toEqual([...sharedCases.keys()].toSorted());
  });

  it.each([...sharedCases.keys()])('should draw the shared pages’ %s surface’s header with PaneHeader', (id) => {
    const surface = sharedCases.get(id)!;
    const ownPanel = Object.entries(ownHeaderPanels).find(([surface]) => surface === id)?.[1];
    if (ownPanel === undefined) {
      expect(surface, `'${id}' is wrapped in MobilePane, or its own panel is listed in ownHeaderPanels`).toContain(
        '<MobilePane id={id}>',
      );
      return;
    }
    expect(surface, `'${id}' draws its own header, so the profile does not wrap it in a second one`).not.toContain(
      '<MobilePane',
    );
    /* The case renders a body that owns a header: the listed panel itself, or a body that renders it. */
    const body = /<([A-Z]\w*)/.exec(surface)?.[1];
    const bodyFile = body === undefined ? undefined : sharedBodyFiles.get(body);
    expect(bodyFile, `'${id}' renders a body the profile loads from a project route file`).toBeDefined();
    const ownModule = ownPanel.replace(/\.tsx$/, '');
    const bodySource = readFileSync(join(projectRoute, bodyFile!), 'utf8');
    const ownComponents = [
      ...bodySource.matchAll(
        new RegExp(`import \\{([^}]+)\\} from '#routes/w\\.\\$workspace\\.\\$project/${ownModule}\\.js'`, 'g'),
      ),
    ].flatMap((match) => match[1]!.split(',').map((name) => name.trim()));
    const rendersOwner =
      bodyFile === ownPanel || ownComponents.some((component) => bodySource.includes(`<${component}`));
    expect(rendersOwner, `${bodyFile} is ${ownPanel} or renders a component from it`).toBe(true);
    expect(readFileSync(join(projectRoute, ownPanel), 'utf8'), `${ownPanel} renders a PaneHeader`).toContain(
      '<PaneHeader',
    );
  });

  it('should render a PaneHeader in MobilePane, the wrapper of every other surface', () => {
    const start = shellSource.indexOf('function MobilePane(');
    expect(start, 'MobilePane is in the phone shell').toBeGreaterThan(-1);
    const wrapper = shellSource.slice(start, shellSource.indexOf('\n}\n', start));
    expect(wrapper).toContain('<PaneHeader title={title} />');
    // The header and the body share the header's slots, so a body can hand its actions to the bar's ⋯ and its model
    // pill to the title, drawn as the chrome title capsule.
    const slots = wrapper.indexOf('<PaneHeaderSlots renderTitle={renderPaneTitleCapsule}>');
    expect(slots, 'MobilePane scopes its header and body in PaneHeaderSlots').toBeGreaterThan(-1);
    expect(slots).toBeLessThan(wrapper.indexOf('<PaneHeader title={title} />'));
    expect(wrapper.indexOf('</PaneHeaderSlots>')).toBeGreaterThan(wrapper.indexOf('</FloatingPanelContentBody>'));
  });

  it.each(flaggedPaneBodies)('should draw the flagged %s pane’s header through MobilePane', (id, path) => {
    const surface = cases.get(id) ?? '';
    const wrapped = surface.includes('<MobilePane id={id}>') || hostSource.includes(`<MobilePane id='${id}'`);
    expect(wrapped, `'${id}' is wrapped in MobilePane`).toBe(true);
    expect(ownHeaderPanels[id], `'${id}' draws no header of its own on a phone`).toBeUndefined();
    expect(statSync(join(appRoot, path)).isFile(), `${path} draws the pane's body`).toBe(true);
  });

  it.each(hostedMenuBodies)('should fold the %s pane actions behind the drawer bar’s ⋯ while hosted', (path) => {
    const source = readFileSync(join(appRoot, path), 'utf8');
    expect(source).toContain('useIsPaneHeaderHosted()');
    expect(source).toContain('<PaneHeaderMenuFill');
  });

  it('should hand a hosted body’s actions to the header only from the reviewed bodies', () => {
    const users = sourceFiles(appRoot)
      .map((file) => relative(appRoot, file).replaceAll('\\', '/'))
      .filter((path) => path !== 'components/ui/floating-panel.tsx')
      .filter((path) => readFileSync(join(appRoot, path), 'utf8').includes('<PaneHeaderMenuFill'));
    expect(users).toEqual([...hostedMenuBodies]);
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

  it('should drag the drawer from the whole header by design: the bar is a grab strip, controls included', () => {
    const source = readFileSync(floatingPanelFile, 'utf8');
    expect(source, 'the drawer bar renders inside DrawerGrabStrip').toContain(
      'return <DrawerGrabStrip>{bar}</DrawerGrabStrip>;',
    );
    // A control that opts out of the drag or stops its press narrows the strip back to the grabber alone.
    expect(source).not.toContain('data-vaul-no-drag');
    expect(source).not.toMatch(/onPointerDown=\{[^}]*chainStopPropagation/u);
    // A pane content layer stacked over the grabber's target is how the header lost its drag before (2026-12-10).
    expect(source).not.toMatch(/isInsideDrawer && depth === 1 && 'relative z-/u);
  });

  it('should give the workbench drawer one surface, whichever pane it shows', () => {
    const surfaceOverrides = `${hostSource}${shellSource}`.match(/has-\[[^\]]*]]?:\[--drawer-surface:[^\]]*]/g) ?? [];
    expect(surfaceOverrides, 'no pane swaps the drawer surface for a ground of its own').toEqual([]);
    expect(shellSource).toContain('[--background:var(--drawer-surface)] [--sidebar-background:var(--drawer-surface)]');
  });

  it('should draw no tabs or splits on a phone by design: the shared Dockview wrapper hides every strip under md', () => {
    const wrapper = readFileSync(dockviewWrapperFile, 'utf8');
    expect(wrapper).toContain(
      "export const phoneHiddenTabStripClass = 'max-md:[&_.dv-tabs-and-actions-container]:!hidden';",
    );
    expect(wrapper).toMatch(/\n\s+phoneHiddenTabStripClass,\n/u);
    const sources = sourceFiles(appRoot).map((file) => [relative(appRoot, file).replaceAll('\\', '/'), file] as const);
    // No dock hides or keeps its strip by a rule of its own: the wrapper alone decides, with no opt-out.
    const ownRules = sources
      .filter(([path]) => path !== 'components/panes/dockview.tsx')
      .filter(([, file]) => readFileSync(file, 'utf8').includes('dv-tabs-and-actions-container]:!hidden'))
      .map(([path]) => path);
    expect(ownRules).toEqual([]);
    const optOuts = sources
      .filter(([, file]) => readFileSync(file, 'utf8').includes('isTabStripKeptOnPhones'))
      .map(([path]) => path);
    expect(optOuts, 'no dock keeps its strip on a phone, the shared pages included').toEqual([]);
  });

  it('should show one file in the phone Editor: a title capsule, no utility tab, launcher or strip action', () => {
    const editor = readFileSync(join(projectRoute, 'chat-editor-layout.tsx'), 'utf8');
    expect(editor, 'the pill names the shown file and lists the open files').toMatch(/titleControl=\{titleControl\}/u);
    expect(editor).toContain('<DockviewOpenFilesComboBox');
    const workbench = readFileSync(workbenchDockFile, 'utf8');
    expect(workbench).toContain('leftHeaderActionsComponent={isPhoneProjection ? undefined : WorkbenchLeftActions}');
    expect(workbench).toContain('projectWorkbenchForPhone(api,');
    // Every panel but a file's draws nothing on a phone: utilities have their own drawers, the launcher is All's.
    const start = workbench.indexOf('const components = {');
    const map = workbench.slice(start, workbench.indexOf('\n};\n', start));
    const entries = map.split('\n').filter((line) => /^\s{2}\S.*: /u.test(line));
    expect(entries.length, 'the panel map is read').toBeGreaterThan(10);
    const unwrapped = entries.filter((line) => !line.includes('desktopOnlyPanel(') && !line.includes('EditorPanel'));
    expect(unwrapped).toEqual([]);
  });

  it('should put a sheet header’s Close in its start slot', () => {
    const offenders = sourceFiles(appRoot).flatMap((file) => {
      const path = relative(appRoot, file).replaceAll('\\', '/');
      return drawerBars(readFileSync(file, 'utf8')).flatMap((bar) => {
        const close = firstClose(bar);
        if (close === -1) {
          return [];
        }
        const start = bar.indexOf('start={');
        const end = bar.indexOf('end={');
        const isInStart = start !== -1 && start < close && (end === -1 || close < end || end < start);
        return isInStart ? [] : [path];
      });
    });
    expect(offenders, 'Close is the first control of a sheet header, never in its title or end slot').toEqual([]);
  });

  it.each(closeAtStartSheets)('should lay out the %s sheet header with Close at the start', (path) => {
    const bars = drawerBars(readFileSync(join(appRoot, path), 'utf8'));
    expect(bars.length, `${path} draws its header with DrawerBar`).toBeGreaterThan(0);
    for (const bar of bars) {
      expect(bar, 'the header lays out through DrawerBar’s slots').toContain('start={');
      expect(firstClose(bar), 'its start slot holds Close').toBeGreaterThan(bar.indexOf('start={'));
    }
  });
});
