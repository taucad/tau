/**
 * The vertex solves compiled on their own, with the kernel's surface words as slots: on `six-axis-arm`, whose build
 * the rules do not cover, every vertex on the line of two planes cut by a quadric is a program of the surface words,
 * and that program must give the kernel's vertex wherever the kernel's table keeps the base structure (X2: 87
 * vertices, exact once the root is fixed by its index at the base).
 */
import { evaluateScalarProgram, failedScalarGuards } from '@taucad/scalar-core';
import type { ScalarGuard } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { evaluateRecord, readBase } from '#base.js';
import type { BasePart } from '#base.js';
import { finish } from '#lift.js';
import { loadModel } from '#fixtures.test-support.js';
import { arithmetic, createTape } from '#tape.js';
import type { Term, Vec, Vec3 } from '#tape.js';
import { equations } from '#solve.js';
import type { ScalarRecord } from '#surfaces.js';
import { readTopology } from '#topology.js';
import type { Topology } from '#topology.js';
import { solveVertices } from '#vertices.js';

type Compiled = Readonly<{
  part: BasePart;
  topology: Topology;
  solved: ReadonlyArray<Vec | undefined>;
  lineQuadric: readonly number[];
  newton: readonly number[];
}>;

/** Compile every part's vertex solves over slots that are the kernel's surface words. */
function compile(fixture: ReturnType<typeof loadModel>) {
  const tape = createTape();
  const math = arithmetic(tape);
  const eq = equations(math);
  const slotOf = new Map<string, number>();
  const baseSlots: number[] = [];
  const guards: ScalarGuard[] = [];
  const pending: Array<{
    value: Term;
    source: ScalarGuard['source'];
    name: string;
  }> = [];
  const parts: Compiled[] = [];
  const coincidences: Array<{ value: Term; detail: string }> = [];
  for (const part of finish(readBase(fixture.table, fixture.shadows))) {
    const word = (index: number): Term => {
      const key = `${String(part.index)}:${String(index)}`;
      let slot = slotOf.get(key);
      if (slot === undefined) {
        slot = baseSlots.length;
        slotOf.set(key, slot);
        baseSlots.push(part.shadows.surfaces[index]!);
      }
      return tape.slot(slot, baseSlots[slot]!);
    };
    const records = part.faces.map((face): ScalarRecord | undefined => {
      const r = face.record;
      if (!r) {
        return undefined;
      }
      const vec = (at: number): Vec => [word(face.offset + at), word(face.offset + at + 1), word(face.offset + at + 2)];
      const tail = (at: number): Term => word(face.offset + at);
      return {
        kind: r.kind,
        origin: vec(0),
        x: vec(3),
        y: vec(6),
        z: vec(9),
        ...(r.kind === 'cylinder' || r.kind === 'sphere' ? { radius: tail(12) } : {}),
        ...(r.kind === 'cone' ? { radius: tail(12), semiAngle: tail(13) } : {}),
        ...(r.kind === 'torus' ? { major: tail(12), minor: tail(13) } : {}),
      };
    });
    const plain = part.faces.map((face) => face.record);
    const topology = finish(readTopology(part, plain, []));
    const { solved } = finish(
      solveVertices({
        eq,
        part: part.index,
        topology,
        records,
        plain,
        auxPlanes: [],
        auxScalar: [],
        corners: [],
        makers: [],
        identical: () => false,
        guard: (name, value, source) => {
          if (tape.live(value)) {
            pending.push({ name, value, source });
          }
        },
        coincidence: (value, detail) => coincidences.push({ value, detail }),
      }),
    );
    const ids = (method: string): number[] => topology.vertices.filter((v) => v.method === method).map((v) => v.id);
    parts.push({
      part,
      topology,
      solved,
      lineQuadric: ids('line-quadric'),
      newton: ids('newton'),
    });
  }
  for (const item of pending) {
    guards.push({
      reg: item.value.r,
      margin: item.source === 'solve' ? 0 : 1e-4,
      source: item.source,
      slots: [],
      name: item.name,
    });
  }
  return {
    program: tape.builder.build(),
    baseSlots,
    slotOf,
    parts,
    guards,
    coincidences,
  };
}

/**
 * The kernel's position of a vertex in a table: the end point of a line or arc trim that ends there, on its face (its
 * end points are curve words; a Bézier trim's are trim poles, which the stored samples leave out).
 */
function kernelVertex(moved: readonly BasePart[], compiled: Compiled, vertex: number): Vec3 {
  for (const [face, loops] of compiled.topology.curves.entries()) {
    for (const [loop, curves] of loops.entries()) {
      for (const [index, ref] of curves.entries()) {
        if ((ref.v0 === vertex || ref.v1 === vertex) && (ref.curve.type === 'line' || ref.curve.type === 'arc')) {
          const movedFace = moved[compiled.part.index]!.faces[face]!;
          const curve = movedFace.loops[loop]![index]!;
          const uv = ref.v0 === vertex ? curve.start : curve.end;
          return evaluateRecord(movedFace.record!, uv[0], uv[1]);
        }
      }
    }
  }
  throw new Error(`vertex ${String(vertex)} has no line or arc trim`);
}

const errorOf = (registers: ArrayLike<number>, point: Vec, kernel: Vec3): number =>
  Math.hypot(
    registers[point[0].r]! - kernel[0],
    registers[point[1].r]! - kernel[1],
    registers[point[2].r]! - kernel[2],
  );

describe('line-against-quadric vertex solves (six-axis-arm)', () => {
  const fixture = loadModel('six-axis-arm');
  const compiled = compile(fixture);
  const lineQuadric = compiled.parts.reduce((sum, part) => sum + part.lineQuadric.length, 0);
  const moved = fixture.samples.filter((sample) => sample.same);

  it('compiles the line-against-quadric solves of the native table', () => {
    // X2 counted 87 on its extractor's table. The native table holds 8 of the 9 parts until V15 tests a trim's curve
    // rather than its control polygon (PA-2 § 2): the writer refuses part 7. On the 8 parts there are 84.
    expect(lineQuadric).toBe(84);
    // Two script refusals (`same: false`: the model throws outside its parameter range, so there is no table to
    // compare) and three builds with the base structure, moving `height`, `reach` and both.
    expect(moved.map((sample) => Object.keys(sample.values).toSorted().join(','))).toEqual([
      'height',
      'reach',
      'height,reach',
    ]);
    expect(fixture.samples.filter((sample) => !sample.same)).toHaveLength(2);
  });

  it('gives the kernel vertex at the base and at every stored sample with the base structure', () => {
    let worst = 0;
    let compared = 0;
    let refused = 0;
    for (const sample of [{ shadows: fixture.shadows }, ...moved]) {
      const parts = finish(readBase(fixture.table, sample.shadows!));
      const slots = compiled.baseSlots.map((_, slot) => slot);
      for (const [key, slot] of compiled.slotOf) {
        const [part, word] = key.split(':').map(Number) as [number, number];
        slots[slot] = sample.shadows![part]!.surfaces[word]!;
      }
      const registers = evaluateScalarProgram(compiled.program, slots);
      const failing = failedScalarGuards(compiled.guards, registers).map((index) => compiled.guards[index]!.name!);
      expect(
        failing.filter((name) => !/: Gauss-Newton (?:residual|root (?:stays isolated|keeps its side))/u.test(name)),
      ).toEqual([]);
      for (const part of compiled.parts) {
        for (const vertex of part.newton) {
          const isRefused = failing.some((name) =>
            name.startsWith(`part ${String(part.part.index)} vertex ${String(vertex)}:`),
          );
          const off = errorOf(registers, part.solved[vertex]!, kernelVertex(parts, part, vertex));
          // From the base vertex the solve finds another crossing of the same surfaces at some samples: those, and no
          // others, are refused.
          expect(isRefused, `part ${String(part.part.index)} vertex ${String(vertex)}`).toBe(off > 1e-6);
          refused += isRefused ? 1 : 0;
        }
        for (const vertex of part.lineQuadric) {
          worst = Math.max(worst, errorOf(registers, part.solved[vertex]!, kernelVertex(parts, part, vertex)));
          compared += 1;
        }
      }
    }
    expect(compared).toBe(lineQuadric * (moved.length + 1));
    expect(worst).toBeLessThan(1e-6);
    expect(refused).toBe(11);
  });

  it('reports the equations an over-determined solve leaves out: zero on every kernel build, not identically', () => {
    // Over the kernel's surface words as independent slots nothing is tangent by construction, so the lift's identity
    // test cannot prove these and would mark them `equality`; on the kernel's own builds they hold.
    const extra = compiled.coincidences.filter((item) => item.detail.includes('holds'));
    expect(extra.length).toBeGreaterThan(0);
    for (const sample of [{ shadows: fixture.shadows }, ...moved]) {
      const slots = compiled.baseSlots.map((_, slot) => slot);
      for (const [key, slot] of compiled.slotOf) {
        const [part, word] = key.split(':').map(Number) as [number, number];
        slots[slot] = sample.shadows![part]!.surfaces[word]!;
      }
      const registers = evaluateScalarProgram(compiled.program, slots);
      for (const item of extra) {
        expect(Math.abs(registers[item.value.r]!), item.detail).toBeLessThan(1e-6);
      }
    }
    const nudged = evaluateScalarProgram(
      compiled.program,
      compiled.baseSlots.map((value, slot) => value + 1e-3 * (slot + 1)),
    );
    expect(extra.some((item) => Math.abs(nudged[item.value.r]!) > 1e-6)).toBe(true);
  });
});
