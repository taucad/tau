/* eslint-disable @typescript-eslint/naming-convention -- OCCT's embind bindings carry OCCT's names (`TopExp_Explorer`, `IsClosed`). */
/* oxlint-disable @typescript-eslint/no-unsafe-assignment -- vitest asymmetric matchers return any */
import { describe, expect, it } from 'vitest';
import { countOpenSolids, openSolidIssues } from '#oc-open-solids.js';
import type { OcOpenSolidBindings } from '#oc-open-solids.js';

/** A shape tree for the fake bindings: a solid holds shells, a shell is closed or not. */
type FakeShape = {
  kind: 'compound' | 'solid' | 'shell' | 'face' | 'edge';
  closed?: boolean;
  children?: FakeShape[];
  deleted: number;
  delete(): void;
};

const shape = (kind: FakeShape['kind'], children: FakeShape[] = [], closed?: boolean): FakeShape => ({
  kind,
  children,
  ...(closed === undefined ? {} : { closed }),
  deleted: 0,
  delete() {
    this.deleted += 1;
  },
});

/** A shell with free edges: `BRep_Tool::IsClosed` is false and it has an edge. */
const openShell = (): FakeShape => shape('shell', [shape('face', [shape('edge')])], false);

const descendants = (root: FakeShape, kind: string): FakeShape[] =>
  (root.children ?? []).flatMap((child) => (child.kind === kind ? [child] : descendants(child, kind)));

const created: Array<{ deleted: number }> = [];

const fakeOc: OcOpenSolidBindings<FakeShape, string> = {
  TopAbs_ShapeEnum: { TopAbs_SOLID: 'solid', TopAbs_SHELL: 'shell', TopAbs_EDGE: 'edge', TopAbs_SHAPE: 'shape' },
  TopExp_Explorer: class {
    public deleted = 0;
    private readonly found: FakeShape[];
    private index = 0;
    public constructor(root: FakeShape, toFind: string) {
      this.found = root.kind === toFind ? [root] : descendants(root, toFind);
      created.push(this);
    }
    public More() {
      return this.index < this.found.length;
    }
    public Next() {
      this.index += 1;
    }
    public Current() {
      return this.found[this.index]!;
    }
    public delete() {
      this.deleted += 1;
    }
  },
  BRep_Tool: { IsClosed: (candidate) => candidate.closed === true },
};

describe('countOpenSolids', () => {
  it('should count every solid in a compound and each one with an open shell once', () => {
    const model = shape('compound', [
      shape('solid', [shape('shell', [], true)]),
      shape('solid', [openShell(), openShell()]),
      shape('solid', [shape('shell', [], true), openShell()]),
    ]);
    expect(countOpenSolids(fakeOc, model)).toEqual({ solids: 3, open: 2 });
  });

  it('should take a solid whose shell has no edge as closed, as a torus face on its natural bounds is', () => {
    expect(countOpenSolids(fakeOc, shape('solid', [shape('shell', [shape('face')], false)]))).toEqual({
      solids: 1,
      open: 0,
    });
  });

  it('should not judge shells and faces outside a solid', () => {
    expect(countOpenSolids(fakeOc, shape('compound', [openShell(), shape('face')]))).toEqual({
      solids: 0,
      open: 0,
    });
  });

  it('should delete every explorer it creates', () => {
    created.length = 0;
    countOpenSolids(fakeOc, shape('compound', [shape('solid', [openShell()])]));
    expect(created.length).toBeGreaterThan(0);
    expect(created.every(({ deleted }) => deleted === 1)).toBe(true);
  });
});

describe('openSolidIssues', () => {
  it('should report one error per part with an open solid, naming the part', () => {
    const issues = openSolidIssues(fakeOc, 'replicad', [
      { name: 'Closed', index: 0, shape: shape('solid', [shape('shell', [], true)]) },
      { name: 'Body', index: 1, shape: shape('solid', [openShell()]) },
      {
        name: 'Pair',
        index: 2,
        shape: shape('compound', [shape('solid', [openShell()]), shape('solid', [shape('shell', [], true)])]),
      },
    ]);
    expect(issues).toEqual([
      {
        code: 'GEOMETRY_INVALID',
        severity: 'error',
        type: 'kernel',
        message: expect.stringMatching(/^Part 'Body' is not a closed solid\. Its solid has a gap in the boundary/),
        details: {
          producer: { kernelId: 'replicad', validator: 'BRep_Tool.IsClosed' },
          geometry: { partName: 'Body', partIndex: 1, solids: 1, openSolids: 1 },
        },
      },
      expect.objectContaining({
        message: expect.stringMatching(/^Part 'Pair' is not a closed solid\. 1 of its 2 solids have a gap/),
        details: expect.objectContaining({ geometry: { partName: 'Pair', partIndex: 2, solids: 2, openSolids: 1 } }),
      }),
    ]);
  });
});
