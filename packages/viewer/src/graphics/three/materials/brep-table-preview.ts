/* oxlint-disable no-bitwise -- Instance flags are bit fields. */
/**
 * One drag of a parameter on the table presenter (BRep WGSL blueprint, work package W43; invariants I2 and I3, D32): each step
 * of a traced artifact's program is written into the words on screen, with the boxes, trim indices, instance transforms
 * and bounds that follow from them. No kernel, no shader and no new buffer. The committed table is never written, so
 * ending the drag copies its words back.
 */

import { applyOutputs, createDrawnCheck, faceKind, transformBox } from '@taucad/brep-table-core';
import type { ArtifactOutput, FaceTable, FaceTableHeader, WordRange } from '@taucad/brep-table-core';

import { brepInstanceWords } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePreviewPlan } from '#graphics/three/materials/brep-table-preview-source.js';
import type { BrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { brepHostTransformWords } from '#graphics/three/materials/brep-table-wgsl.js';

type Box = FaceTableHeader['bounds'];

/** Words of a face record, a face box and an instance record (face-table-v1.md §§ 5.1, 5.2, 7.1), and an instance's transform in it. */
const recordWords = { face: 16, faceBox: 6, instance: 16 } as const;
const transformAt = 4;
const transformWords = 12;

/** Instance flag bits (face-table-v1.md § 7.1): hidden, operand. */
const undrawnInstance = 3;

/** How much an instance may grow before the grids split for its committed size are too coarse for it. */
const growthTolerance = 1e-5;

/**
 * Draws the steps of one artifact's program on a presenter.
 *
 * @public
 */
export type BrepTablePreview = Readonly<{
  /**
   * Writes a step.
   *
   * @param plan - The program lane's plan, made from this artifact.
   * @returns Whether it is on the presenter; `refused` leaves the presenter as it was.
   */
  draw: (plan: BrepTablePreviewPlan) => 'drawn' | 'refused';
  /**
   * Writes the committed words back.
   *
   * @returns Whether anything was written.
   */
  clear: () => boolean;
}>;

/**
 * The table as it is on screen: the pack's words, which the presenter's writes keep up to date, read as a table. The
 * pack's own `table` stays the committed one.
 *
 * @param pack - The pack on the presenter.
 * @returns A table over the pack's words, with no copy.
 */
export const drawnBrepTable = ({ table, words }: BrepTablePack): FaceTable => {
  const moved = (view: Uint32Array | Float32Array): readonly [ArrayBuffer, number, number] => [
    words.buffer,
    words.byteOffset + view.byteOffset - table.surfaceBlock.byteOffset,
    view.length,
  ];
  return {
    ...table,
    surfaceBlock: words.subarray(0, table.surfaceBlock.length),
    words: (part, section) => new Uint32Array(...moved(table.words(part, section))),
    floats: (part, section) => new Float32Array(...moved(table.floats(part, section))),
  };
};

const emptyBox = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

const addBox = (into: number[], box: ArrayLike<number>, at = 0): void => {
  for (let axis = 0; axis < 3; axis++) {
    into[axis] = Math.min(into[axis]!, box[at + axis]!);
    into[axis + 3] = Math.max(into[axis + 3]!, box[at + axis + 3]!);
  }
};

const transformOf = (instances: Float32Array, instance: number): Float32Array => {
  const at = instance * recordWords.instance + transformAt;
  return instances.subarray(at, at + transformWords);
};

/** The table's own words, as the values of the outputs that write them. */
const valuesOf = (table: FaceTable, outputs: readonly ArtifactOutput[]): Float64Array => {
  const sections = new Map<string, Float32Array>();
  const floatsOf = (
    part: number,
    section: 'instances' | Exclude<ArtifactOutput['section'], undefined>,
  ): Float32Array => {
    const key = `${section}${part}`;
    const floats = sections.get(key) ?? table.floats(part, section);
    sections.set(key, floats);
    return floats;
  };
  return Float64Array.from(outputs, (output) =>
    output.instance === undefined
      ? floatsOf(output.part, output.section)[output.word]!
      : transformOf(floatsOf(-1, 'instances'), output.instance)[output.component]!,
  );
};

/** The world bounds of the drawn instances, as the table's writer computes them; a step reads the parts it changed. */
const worldBoundsOf = (table: FaceTable): ((changedParts: Iterable<number>) => Box) => {
  const boxOf = (part: number): number[] => {
    const boxes = table.floats(part, 'faceBoxes');
    const out = emptyBox();
    for (let at = 0; at < boxes.length; at += recordWords.faceBox) {
      addBox(out, boxes, at);
    }
    return out;
  };
  const instances = table.words(-1, 'instances');
  const transforms = table.floats(-1, 'instances');
  const partBoxes = table.header.parts.map((_, part) => boxOf(part));
  return (changedParts) => {
    for (const part of changedParts) {
      partBoxes[part] = boxOf(part);
    }
    const world = emptyBox();
    for (let instance = 0; instance < table.header.instances.length; instance++) {
      const at = instance * recordWords.instance;
      if ((instances[at + 1]! & undrawnInstance) === 0) {
        const transform = [...transformOf(transforms, instance)] as unknown as Parameters<typeof transformBox>[1];
        addBox(world, transformBox(partBoxes[instances[at]!] as unknown as Box, transform));
      }
    }
    return world as unknown as Box;
  };
};

/**
 * Which outputs the grids of Bézier sets were split for: a net's words, and the scale of an instance that draws a net.
 * The grids are chosen when a table is packed, so a step that bends a net or enlarges its instance would be drawn over
 * the chord they hold.
 *
 * @returns Whether the grids still hold a plan's surfaces.
 */
const gridCheckOf = (
  { table }: BrepTablePack,
  outputs: readonly ArtifactOutput[],
): ((plan: BrepTablePreviewPlan) => boolean) => {
  /** By part, for a part with a net: the words of its `surfaces` that are a net's record. */
  const netWords = table.header.parts.map((_, part) => {
    const faces = table.words(part, 'faces');
    const { length } = table.words(part, 'surfaces');
    let marks: Uint8Array<ArrayBuffer> | undefined;
    for (let at = 0; at < faces.length; at += recordWords.face) {
      if (faces[at] === faceKind.bezierSet) {
        // Records lie in face order, each up to the next face's.
        marks ??= new Uint8Array(length);
        marks.fill(1, faces[at + 1], faces[at + recordWords.face + 1] ?? length);
      }
    }
    return marks;
  });
  const nets = new Set<number>();
  /** The outputs of the linear part of each instance that draws a net. */
  const scales = new Map<number, number[]>();
  const instances = table.words(-1, 'instances');
  for (const [index, output] of outputs.entries()) {
    if (output.instance !== undefined) {
      if (output.component < 9 && netWords[instances[output.instance * recordWords.instance]!] !== undefined) {
        scales.set(output.instance, [...(scales.get(output.instance) ?? []), index]);
      }
    } else if (output.section === 'surfaces' && netWords[output.part]?.[output.word] === 1) {
      nets.add(index);
    }
  }
  const committed = table.floats(-1, 'instances');
  const largestAxis = (transform: ArrayLike<number>): number =>
    Math.max(...[0, 3, 6].map((axis) => Math.hypot(transform[axis]!, transform[axis + 1]!, transform[axis + 2]!)));
  return ({ moved, outputs: values }) => {
    if (nets.size > 0 && moved.some((output) => nets.has(output))) {
      return false;
    }
    for (const [instance, linear] of scales) {
      const transform = [...transformOf(committed, instance)];
      const before = largestAxis(transform);
      for (const index of linear) {
        transform[outputs[index]!.component!] = values[index]!;
      }
      if (largestAxis(transform) > before * (1 + growthTolerance)) {
        return false;
      }
    }
    return true;
  };
};

/**
 * What a step, or the end of a preview, changed on screen.
 *
 * @public
 */
export type BrepTableMoved = Readonly<{
  /** The faces whose surface or trims were written, as `[part, face]`. */
  faces: ReadonlyArray<readonly [number, number]>;
  /** The instances whose transform was written. */
  instances: Iterable<number>;
  /** Whether the words are the committed ones again. */
  isCommitted: boolean;
}>;

/**
 * Creates the preview of a traced artifact's program on a presenter that shows its table.
 *
 * @param presenter - The presenter. Its pack holds the artifact's table, or one of equal words.
 * @param outputs - The artifact's outputs, or the words of an estimate between builds.
 * @param options - `onMoved` is called after each write with what it changed, for what is drawn beside the faces.
 *   `isEstimate` draws a net that bends or grows on the grid it was split for: the chord that adds is small beside what
 *   an estimate may be off, and the next build's table is split afresh.
 * @returns The preview; drop it when the presenter shows another pack.
 * @public
 */
export const createBrepTablePreview = (
  presenter: BrepTablePresenter,
  outputs: readonly ArtifactOutput[],
  { onMoved, isEstimate = false }: Readonly<{ onMoved?: (moved: BrepTableMoved) => void; isEstimate?: boolean }> = {},
): BrepTablePreview => {
  const pack = presenter.pack();
  const committed = pack.table;
  const table = drawnBrepTable(pack);
  const boundsOf = worldBoundsOf(table);
  const doGridsHold = isEstimate ? () => true : gridCheckOf(pack, outputs);
  // Where every output goes is worked out by the first call: here, with the words there are, and not in the first step.
  applyOutputs({
    table,
    outputs,
    values: {
      lane: 'program',
      slots: new Float64Array(0),
      outputs: valuesOf(table, outputs),
      moved: [],
    },
  });
  // A step whose faces are not sound is refused like one whose guard failed. A pose moves faces whole: nothing to test.
  // Nor is an estimate tested: it is shown as one, and made in the middle of a drag, where a check takes too long to make.
  const isChecked = !isEstimate && outputs.some(({ instance }) => instance === undefined);
  const check = isChecked ? createDrawnCheck(committed) : undefined;
  /** The ranges written since the committed words were on screen, by their first word: how far each goes. */
  const written = new Map<number, number>();
  const posed = new Set<number>();
  const changedParts = new Set<number>();

  // oxlint-disable-next-line max-params -- The words, and what moved with them.
  const write = (ranges: readonly WordRange[], instances: Iterable<number>, bounds: Box): void => {
    for (const { start, words } of ranges) {
      presenter.writeWords(start, words);
    }
    const transforms = table.floats(-1, 'instances');
    for (const instance of instances) {
      presenter.writeHost(
        pack.host[3]! + instance * brepHostTransformWords,
        brepInstanceWords(transformOf(transforms, instance)),
      );
    }
    presenter.indexTrims();
    presenter.setBounds(bounds);
  };

  return {
    draw(plan) {
      if (!doGridsHold(plan)) {
        return 'refused';
      }
      let applied: ReturnType<typeof applyOutputs>;
      try {
        applied = applyOutputs({ table, outputs, values: plan, check });
      } catch (error) {
        // A value past `f32`, a face that is not sound, or a plan of another artifact: nothing is written.
        if (error instanceof RangeError) {
          return 'refused';
        }
        throw error;
      }
      const { ranges, faces, instances } = applied;
      if (ranges.length > 0) {
        for (const { start, words } of ranges) {
          written.set(start, Math.max(written.get(start) ?? 0, start + words.length));
        }
        for (const instance of instances) {
          posed.add(instance);
        }
        const parts = new Set(faces.map(([part]) => part));
        for (const part of parts) {
          changedParts.add(part);
        }
        write(ranges, instances, boundsOf(parts));
        onMoved?.({ faces, instances, isCommitted: false });
      }
      return 'drawn';
    },
    clear() {
      if (written.size === 0) {
        return false;
      }
      const ranges = [...written].map(([start, end]) => ({
        start,
        words: committed.surfaceBlock.subarray(start, end),
      }));
      for (const { start, words } of ranges) {
        table.surfaceBlock.set(words, start);
      }
      boundsOf(changedParts);
      write(ranges, posed, committed.header.bounds);
      onMoved?.({ faces: [], instances: posed, isCommitted: true });
      written.clear();
      posed.clear();
      changedParts.clear();
      return true;
    },
  };
};
