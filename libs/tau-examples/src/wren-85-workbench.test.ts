// @vitest-environment node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const projectRoot = join(import.meta.dirname, 'kernels/replicad/wren-85-micro-drone');
const recordsRoot = join(projectRoot, 'workbench');

type Tab = { kind: string; view?: string; pane?: string };
type Node = { kind: string; children?: Node[]; tabs?: Tab[]; size?: number };
type View = { version: number; entryPath: string; name: string; selectedKernelView?: string };

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const layout = readJson<{ version: number; viewer: Node }>(join(recordsRoot, 'layout.json'));
const views = Object.fromEntries(
  readdirSync(join(recordsRoot, 'views')).map((file) => [
    file.replace(/\.json$/u, ''),
    readJson<View>(join(recordsRoot, 'views', file)),
  ]),
);

/** Every view tab of a layout tree, in reading order. */
const viewTabs = (node: Node): string[] => [
  ...(node.tabs ?? []).flatMap(({ kind, view }) => (kind === 'view' && view ? [view] : [])),
  ...(node.children ?? []).flatMap((child) => viewTabs(child)),
];

describe('Wren 85 workbench records', () => {
  it('should open one view record for every view tab of the layout', () => {
    expect(layout.version).toBe(1);
    expect(viewTabs(layout.viewer)).toStrictEqual(['assembly', 'board', 'schematic', 'pcb']);
    expect(Object.keys(views).toSorted()).toStrictEqual(['assembly', 'board', 'pcb', 'schematic']);
  });

  it('should give the assembly the large pane and stack the three board views beside it', () => {
    const [main, side] = layout.viewer.children ?? [];
    expect(main?.tabs).toStrictEqual([{ kind: 'view', view: 'assembly' }]);
    expect(main?.size).toBeGreaterThan(side?.size ?? Number.POSITIVE_INFINITY);
    expect(side?.children).toHaveLength(3);
  });

  it('should point the main view at the canopy-off assembly and the others at the board', () => {
    expect(views['assembly']?.entryPath).toBe('assembly/wren-85-open.usda');
    expect(views['board']).toMatchObject({ entryPath: 'board.tsx', selectedKernelView: 'board' });
    expect(views['schematic']).toMatchObject({ entryPath: 'board.tsx', selectedKernelView: 'schematic' });
    expect(views['pcb']).toMatchObject({ entryPath: 'board.tsx', selectedKernelView: 'pcb' });
    for (const { entryPath } of Object.values(views)) {
      expect(existsSync(join(projectRoot, entryPath)), entryPath).toBe(true);
    }
  });
});
