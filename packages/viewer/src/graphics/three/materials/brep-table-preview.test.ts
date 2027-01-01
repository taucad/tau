// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { Box3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { planPreview } from '@taucad/scalar-core';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { ArtifactOutput, FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { loadBrepTable, packBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { createBrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import { createBrepTablePreviewSource } from '#graphics/three/materials/brep-table-preview-source.js';
import type {
  BrepTablePreviewOutcome,
  BrepTablePreviewPlan,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import { bezierRecord, bezierTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';

const directoryOf = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

/** The example models, and a bracket whose parameters pose its instance; each with fresh kernel tables at other values. */
const examples = directoryOf('brep-table-fixtures/');
const checks = directoryOf('../../../../../core/brep-lift/src/fixtures/check/');
const models = [
  { model: 'hollow-box', root: examples },
  { model: 'ibeam', root: examples },
  { model: 'drinking-glass', root: examples },
  { model: 'posed-bracket', root: checks },
] as const;

type Values = Readonly<Record<string, number>>;
type Manifest = Readonly<Record<string, ReadonlyArray<Readonly<{ file: string; values: Values }>>>>;

const bytesOf = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(path)));

const tracedOf = (root: string, model: string) => {
  const content = bytesOf(`${root}${model}.tpa0.gz`);
  const load = loadBrepTable(content);
  if (!load.ok || load.artifact?.capability !== 'traced') {
    throw new Error(`${model}: no traced artifact`);
  }
  const builds = (JSON.parse(readFileSync(`${root}manifest.json`, 'utf8')) as Manifest)[model]!;
  return { content, pack: load.pack, artifact: load.artifact, builds };
};

/** The program lane's plan at some values, or undefined for another lane. */
const planAt = (artifact: TracedArtifact, values: Values): BrepTablePreviewPlan | undefined => {
  const changed = Object.fromEntries(Object.entries(values).map(([name, value]) => [`/${name}`, value]));
  const plan = planPreview(artifact, changed);
  return plan.lane === 'program' ? plan : undefined;
};

const boundsOf = (presenter: BrepTablePresenter): number[] => {
  const { min, max } = presenter.mesh.geometry.boundingBox ?? new Box3();
  return [...min.toArray(), ...max.toArray()];
};

/** A table read afresh from the words a pack has now: what a load of an artifact with these values packs. */
const freshPackOf = ({ table, words }: BrepTablePack): BrepTablePack => {
  const bytes = new Uint8Array(table.bytes);
  bytes.set(
    new Uint8Array(words.buffer, words.byteOffset, table.surfaceBlock.byteLength),
    table.surfaceBlock.byteOffset - table.bytes.byteOffset,
  );
  // Strict: the derived boxes must be the words' own (V8).
  const read = readParametricArtifact(bytes, { strict: true });
  if (!read.ok) {
    throw new Error(JSON.stringify(read.issues[0]));
  }
  return packBrepTable(read.value.table);
};

/** The host block's words before its trim directory: the header, the draws and the transforms. */
const drawsAndTransforms = ({ host, counts }: BrepTablePack): number[] => [
  ...host.subarray(8, host[3]! + counts.instances * 24),
];

describe('createBrepTablePreview', () => {
  it.each(models)('should put on screen what a fresh table at the same values packs, $model', ({ model, root }) => {
    const { content, pack, artifact, builds } = tracedOf(root, model);
    const committed = new Uint8Array(content);
    const presenter = createBrepTablePresenter(pack);
    const preview = createBrepTablePreview(presenter, artifact.outputs);
    let drawn = 0;
    for (const { file, values } of builds) {
      const plan = planAt(artifact, values);
      if (plan === undefined) {
        continue;
      }
      drawn += 1;
      expect(preview.draw(plan)).toBe('drawn');

      const fresh = freshPackOf(pack);
      expect(drawsAndTransforms(pack)).toEqual(drawsAndTransforms(fresh));
      // Every index is rebuilt: none is left out of the directory.
      for (const { globalFace, offset } of pack.trims) {
        expect(pack.host[pack.host[7]! + globalFace]).toBe(offset);
      }
      // The bounds follow the drag to those of the kernel's own table at these values. The kernel writes the bracket's
      // pose into its faces, whose boxes are tighter than the box of a turned part.
      const kernel = loadBrepTable(bytesOf(`${root}${file}`));
      const bounds = kernel.ok ? kernel.pack.table.header.bounds : [];
      for (const [axis, value] of boundsOf(presenter).entries()) {
        const outside = (axis < 3 ? 1 : -1) * (value - bounds[axis]!);
        expect(outside).toBeLessThan(5e-4);
        expect(outside).toBeGreaterThan(model === 'posed-bracket' ? -20 : -5e-4);
      }
      expect(boundsOf(presenter)).not.toEqual([...pack.table.header.bounds]);
    }

    expect(drawn).toBeGreaterThan(0);
    // Dragged back to where it started, the bounds are the writer's own.
    expect(preview.draw(planAt(artifact, {})!)).toBe('drawn');
    for (const [axis, value] of boundsOf(presenter).entries()) {
      expect(value).toBeCloseTo(pack.table.header.bounds[axis]!, 3);
    }
    // The committed bytes are not the ones on screen.
    expect(content).toEqual(committed);
    presenter.dispose();
  });

  it.each(models)('should bring the committed words back exactly when it is cleared, $model', ({ model, root }) => {
    const { pack, artifact, builds } = tracedOf(root, model);
    const [words, host] = [new Uint32Array(pack.words), new Uint32Array(pack.host)];
    const presenter = createBrepTablePresenter(pack);
    const preview = createBrepTablePreview(presenter, artifact.outputs);
    expect(preview.clear()).toBe(false);
    for (const { values } of builds) {
      const plan = planAt(artifact, values);
      if (plan !== undefined) {
        preview.draw(plan);
      }
    }
    expect(pack.words).not.toEqual(words);

    expect(preview.clear()).toBe(true);
    expect(pack.words).toEqual(words);
    // An index's own words, then whatever a longer one left in its room.
    expect(drawsAndTransforms(pack)).toEqual(drawsAndTransforms({ ...pack, host }));
    for (const { offset } of pack.trims) {
      const start = pack.host[7]! + offset;
      const length = host[start + 3 + host[start]!]!;
      expect(pack.host.subarray(start, start + length)).toEqual(host.subarray(start, start + length));
    }
    expect(boundsOf(presenter)).toEqual([...pack.table.header.bounds]);
    expect(preview.clear()).toBe(false);
    presenter.dispose();
  });

  it('should index the trims once a step, and write nothing for a step that changes no word', () => {
    const { pack, artifact, builds } = tracedOf(examples, 'hollow-box');
    const presenter = createBrepTablePresenter(pack);
    const [writeWords, indexTrims] = [vi.fn(presenter.writeWords), vi.fn(presenter.indexTrims)];
    const preview = createBrepTablePreview({ ...presenter, writeWords, indexTrims }, artifact.outputs);
    expect(writeWords).not.toHaveBeenCalled();
    const plan = planAt(artifact, builds[0]!.values)!;
    preview.draw(plan);
    expect(indexTrims).toHaveBeenCalledOnce();
    const writes = writeWords.mock.calls.length;
    expect(writes).toBeGreaterThan(0);

    expect(preview.draw(plan)).toBe('drawn');
    expect(writeWords).toHaveBeenCalledTimes(writes);
    presenter.dispose();
  });

  describe('steps it refuses', () => {
    const net = bezierRecord([6, 3], [sweptNet(1)]).words;
    const planOf = (outputs: readonly number[], moved: readonly number[]): BrepTablePreviewPlan => ({
      lane: 'program',
      slots: new Float64Array(1),
      outputs: Float64Array.from(outputs),
      moved,
    });
    const refusing = (table: FaceTable, outputs: readonly ArtifactOutput[], options = {}) => {
      const pack = packBrepTable(table);
      const words = new Uint32Array(pack.words);
      const presenter = createBrepTablePresenter(pack);
      const { draw } = createBrepTablePreview(presenter, outputs, options);
      return { draw, isUnchanged: () => pack.words.every((word, index) => word === words[index]) };
    };

    it('should refuse to bend a net its grids were not split for, and draw a step that leaves the net alone', () => {
      const table = bezierTable(net, 2);
      // A pole of the second face's net, and a component of the instance's translation.
      const pole = net.length + 24;
      const outputs: ArtifactOutput[] = [
        { reg: 0, part: 0, section: 'surfaces', word: pole },
        { reg: 1, instance: 0, component: 9 },
      ];
      const { draw, isUnchanged } = refusing(table, outputs);
      const committed = table.floats(0, 'surfaces')[pole]!;

      expect(draw(planOf([committed + 1, 5], [0, 1]))).toBe('refused');
      expect(isUnchanged()).toBe(true);
      expect(draw(planOf([committed, 5], [1]))).toBe('drawn');
      expect(isUnchanged()).toBe(false);
    });

    it('should bend a net for an estimate, which is off by more than the grid is', () => {
      const pole = net.length + 24;
      const table = bezierTable(net, 2);
      const { draw } = refusing(table, [{ reg: 0, part: 0, section: 'surfaces', word: pole }], { isEstimate: true });

      expect(draw(planOf([table.floats(0, 'surfaces')[pole]! + 1], [0]))).toBe('drawn');
    });

    it('should refuse to enlarge an instance that draws a net, and draw it turned or smaller', () => {
      const outputs = [0, 1, 3, 4, 8].map((component, reg): ArtifactOutput => ({ reg, instance: 0, component }));
      const scaled = (scale: number, angle: number): readonly number[] => {
        const [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
        return [scale * cosine, scale * sine, -scale * sine, scale * cosine, scale];
      };
      const { draw, isUnchanged } = refusing(bezierTable(net, 1), outputs);

      expect(draw(planOf(scaled(2, 0), [0, 3, 4]))).toBe('refused');
      expect(isUnchanged()).toBe(true);
      expect(draw(planOf(scaled(1, 0.3), [0, 1, 2, 3]))).toBe('drawn');
      expect(draw(planOf(scaled(0.5, 0.3), [0, 1, 2, 3, 4]))).toBe('drawn');
    });

    it('should refuse a step whose trims leave their face, keep the picture on show and draw the next', () => {
      const { pack, artifact, builds } = tracedOf(examples, 'hollow-box');
      const presenter = createBrepTablePresenter(pack);
      const preview = createBrepTablePreview(presenter, artifact.outputs);
      const plan = planAt(artifact, builds[0]!.values)!;
      expect(preview.draw(plan)).toBe('drawn');
      const words = new Uint32Array(pack.words);
      // The upper end of a face's box, without the trims that go with it: what a rule with a mistake would write.
      const end = artifact.outputs.findIndex(({ section, word }) => section === 'faces' && word % 16 === 8);
      const outputs = Float64Array.from(plan.outputs);
      outputs[end]! -= 1;

      expect(preview.draw({ ...plan, outputs })).toBe('refused');
      expect(pack.words).toEqual(words);
      expect(preview.draw(planAt(artifact, {})!)).toBe('drawn');
      expect(pack.words).not.toEqual(words);
      // An estimate is not tested.
      const estimate = createBrepTablePreview(presenter, artifact.outputs, { isEstimate: true });
      expect(estimate.draw({ ...plan, outputs })).toBe('drawn');
      presenter.dispose();
    });

    it('should refuse a value that is no finite f32, and a plan of another artifact', () => {
      const { draw, isUnchanged } = refusing(bezierTable(net, 1), [{ reg: 0, instance: 0, component: 9 }]);

      expect(draw(planOf([1e39], [0]))).toBe('refused');
      expect(draw(planOf([1, 2], [0]))).toBe('refused');
      expect(isUnchanged()).toBe(true);
    });
  });
});

describe('createBrepTablePreviewSource', () => {
  const step: BrepTablePreviewStep = {
    content: new Uint8Array(0),
    plan: { lane: 'program', slots: new Float64Array(0), outputs: new Float64Array(0), moved: [] },
  };

  it('should answer for the connected view, and keep the step on show for one that connects later', () => {
    const source = createBrepTablePreviewSource();
    expect(source.show(step)).toBe('waiting');

    const draw = vi.fn<(next: BrepTablePreviewStep | undefined) => BrepTablePreviewOutcome>(() => 'refused');
    const disconnect = source.connect(draw);
    expect(draw.mock.calls).toEqual([[step]]);
    expect(source.show({ ...step })).toBe('refused');
    source.clear();
    expect(draw).toHaveBeenLastCalledWith(undefined);

    disconnect();
    expect(source.show(step)).toBe('waiting');
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it('should keep a view that took the place of the one that disconnects', () => {
    const source = createBrepTablePreviewSource();
    const disconnect = source.connect(() => 'waiting');
    source.connect(() => 'drawn');
    disconnect();

    expect(source.show(step)).toBe('drawn');
  });
});
