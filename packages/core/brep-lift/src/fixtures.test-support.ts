/**
 * Stored inputs of the lift tests: kernel face tables of X4's three models and `six-axis-arm`, written offline by the
 * fork's native extractor at the base point and at sample points (`src/fixtures/<model>.json.gz`), and X4's stored
 * traces (`src/fixtures/trace-<model>.json`, X1's tracer format). No kernel runs in a test (I5).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable, FaceTablePartInput, PartShadows } from '@taucad/brep-table-core';
import type { ScalarSlot, ScalarStructural } from '@taucad/scalar-core';

import { liftInterpreter } from '#rules/interpreter.js';
import type { LiftExpression, LiftInput, LiftNode, LiftRuleName, LiftScriptGuard, TracedOperation } from '#types.js';

const fixtureDirectory = new URL('fixtures/', import.meta.url);

type Encoded = Readonly<{
  name: string;
  componentId: string;
  selector: string;
  closed: boolean;
  material: number;
  tolerance: { surfaceFit: number; trimApproximation: number };
  parameterMaps?: string;
  sections: Record<'faces' | 'surfaces' | 'loops' | 'curves' | 'trimPoles', string>;
  shadows: Record<'faces' | 'surfaces' | 'curves' | 'trimPoles', string>;
}>;

/** Sparse words of a sample by section; a section left out keeps the base's words (six-axis-arm keeps only the two
 * sections its vertex test reads). */
type Delta = Partial<Record<'faces' | 'surfaces' | 'curves' | 'trimPoles', { i: string; v: string }>>;

type EncodedSample = Readonly<{
  values: Record<string, number>;
  structure: string;
  delta?: Delta[];
  error?: string;
}>;

type EncodedFixture = Readonly<{
  model: string;
  defaults: Record<string, number | boolean>;
  structure: string;
  parts: Encoded[];
  samples: EncodedSample[];
  breaks: Array<{ name: string; stable: number; broken: number; runs: number }>;
}>;

/** One kernel run at a sample point. */
export type Sample = Readonly<{
  values: Readonly<Record<string, number>>;
  /** Whether the kernel's table there has the base structure. */
  same: boolean;
  /** The kernel's shadows there, when `same`. */
  shadows?: readonly PartShadows[];
}>;

/** A model's stored tables. */
export type ModelFixture = Readonly<{
  model: string;
  defaults: Readonly<Record<string, number | boolean>>;
  table: FaceTable;
  shadows: readonly PartShadows[];
  parameterMaps: ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>;
  samples: readonly Sample[];
  /** Kernel topology breaks bisected to 1e-10: the last value with the base structure and the first without. */
  breaks: ReadonlyArray<Readonly<{ name: string; stable: number; broken: number }>>;
}>;

const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => {
  const buffer = Buffer.from(base64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buffer.byteLength));
  out.set(buffer);
  return out;
};
const u32 = (base64: string): Uint32Array => new Uint32Array(bytesOf(base64).buffer);
const f32 = (base64: string): Float32Array => new Float32Array(bytesOf(base64).buffer);
const f64 = (base64: string): Float64Array => new Float64Array(bytesOf(base64).buffer);

const shadowKeys = ['faces', 'surfaces', 'curves', 'trimPoles'] as const;

/**
 * Loads a model's tables.
 * @param model - The example id.
 * @returns The base table, its shadows and the samples.
 */
export function loadModel(model: string): ModelFixture {
  const fixture = JSON.parse(
    gunzipSync(readFileSync(new URL(`${model}.json.gz`, fixtureDirectory))).toString('utf8'),
  ) as EncodedFixture;
  const parts: FaceTablePartInput[] = fixture.parts.map((part) => ({
    name: part.name,
    componentId: part.componentId,
    selector: part.selector,
    closed: part.closed,
    material: part.material,
    tolerance: part.tolerance,
    sections: {
      faces: u32(part.sections.faces),
      surfaces: u32(part.sections.surfaces),
      loops: u32(part.sections.loops),
      curves: u32(part.sections.curves),
      trimPoles: f32(part.sections.trimPoles),
    },
  }));
  const shadows = fixture.parts.map(
    (part): PartShadows => ({
      faces: f64(part.shadows.faces),
      surfaces: f64(part.shadows.surfaces),
      curves: f64(part.shadows.curves),
      trimPoles: f64(part.shadows.trimPoles),
    }),
  );
  const written = writeFaceTable({
    build: {
      kernel: 'replicad',
      kernelVersion: 'fork-ext',
      extractor: 'replicad-face-table',
      extractorVersion: '3',
    },
    parts,
    instances: parts.map((_, part) => ({
      part,
      transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    })),
    materials: [
      {
        authored: false,
        colour: [0.7, 0.7, 0.7],
        opacity: 1,
        roughness: 0.5,
        metallic: 0,
      },
    ],
  });
  if (!written.ok) {
    throw new Error(`${model}: ${JSON.stringify(written.issues.slice(0, 3))}`);
  }
  const read = readFaceTable(written.value, { strict: true });
  if (!read.ok) {
    throw new Error(`${model}: ${JSON.stringify(read.issues.slice(0, 3))}`);
  }
  const samples = fixture.samples.map((sample): Sample => {
    const same = sample.structure === fixture.structure && sample.delta !== undefined;
    if (!same) {
      return { values: sample.values, same };
    }
    const moved = shadows.map((part, index): PartShadows => {
      const delta = sample.delta![index]!;
      const words = (key: (typeof shadowKeys)[number]): Float64Array => {
        const out = Float64Array.from(part[key]);
        const section = delta[key];
        if (!section) {
          return out;
        }
        const at = u32(section.i);
        const values = f64(section.v);
        for (const [k, word] of at.entries()) {
          out[word] = values[k]!;
        }
        return out;
      };
      return {
        faces: words('faces'),
        surfaces: words('surfaces'),
        curves: words('curves'),
        trimPoles: words('trimPoles'),
      };
    });
    return { values: sample.values, same, shadows: moved };
  });
  return {
    model,
    defaults: fixture.defaults,
    table: read.value,
    shadows,
    parameterMaps: fixture.parts.map((part) => (part.parameterMaps ? bytesOf(part.parameterMaps) : undefined)),
    samples,
    breaks: fixture.breaks,
  };
}

type TraceNode = Readonly<{
  id: number;
  op: string;
  v: number;
  a: Array<number | { c: number }>;
  name?: string;
}>;
type TraceLeaf = Readonly<{ path: string; value: number; expr?: number }>;
type TraceCall = Readonly<{
  seq: number;
  name: string;
  strings?: string[];
  leaves: TraceLeaf[];
}>;
type TraceGuard = Readonly<{
  text: string;
  kind: string;
  a: number | { c: number };
  b: number | { c: number };
  outcome: boolean;
}>;
type Trace = Readonly<{
  example: string;
  params: Record<string, { kind: string; value: number | boolean }>;
  calls: TraceCall[];
  nodes: Record<string, TraceNode>;
  guards: TraceGuard[];
}>;

/** The Replicad plugin's mapping from its operations to the rule vocabulary, as W33 will declare it. */
export const replicadRules: ReadonlyMap<string, LiftRuleName> = new Map<string, LiftRuleName>([
  ['draw', 'draw'],
  ['BaseSketcher2d.lineTo', 'pen.lineTo'],
  ['BaseSketcher2d.line', 'pen.line'],
  ['BaseSketcher2d.hLine', 'pen.hLine'],
  ['BaseSketcher2d.vLine', 'pen.vLine'],
  ['BaseSketcher2d.hLineTo', 'pen.hLineTo'],
  ['BaseSketcher2d.vLineTo', 'pen.vLineTo'],
  ['BaseSketcher2d.tangentArc', 'pen.tangentArc'],
  ['DrawingPen.close', 'pen.close'],
  ['DrawingPen.closeWithMirror', 'pen.closeWithMirror'],
  ['Drawing.mirror', 'drawing.mirror'],
  ['Drawing.fuse', 'drawing.fuse'],
  ['drawRoundedRectangle', 'drawing.roundedRectangle'],
  ['drawRectangle', 'drawing.rectangle'],
  ['drawCircle', 'drawing.circle'],
  ['Drawing.sketchOnPlane', 'sketch.onPlane'],
  ['Sketch.extrude', 'solid.extrude'],
  ['Sketch.revolve', 'solid.revolve'],
  ['_3DShape.shell', 'solid.shell'],
  ['_3DShape.fillet', 'solid.fillet'],
  ['_3DShape.translate', 'solid.translate'],
  ['_3DShape.fuse', 'solid.fuse'],
  ['_3DShape.cut', 'solid.cut'],
  ['FaceFinder.inPlane', 'faces.inPlane'],
  ['FaceFinder.inDirection', 'faces.inDirection'],
  ['FaceFinder.parallelTo', 'faces.parallelTo'],
  ['FaceFinder.inBox', 'faces.inBox'],
  ['EdgeFinder.inPlane', 'edges.inPlane'],
  ['EdgeFinder.inDirection', 'edges.inDirection'],
  ['EdgeFinder.parallelTo', 'edges.parallelTo'],
  ['EdgeFinder.inBox', 'edges.inBox'],
  ['EdgeFinder.ofLength', 'edges.ofLength'],
]);

const traceOps: Readonly<Record<string, string>> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '%': 'mod',
  '**': 'pow',
  neg: 'neg',
};

/** What a stored trace gives the lift. */
export type TraceInput = Pick<LiftInput, 'slots' | 'structural' | 'operations' | 'guards' | 'rules'>;

/**
 * Converts one of X4's stored traces to the lift's input. A parameter node becomes `op: 'parameter'` labelled with its
 * pointer; leaves are put back into their argument paths; string arguments (`[0]=XZ`) likewise.
 * @param model - The example id.
 * @param replace - Replace a leaf by a literal (the coincidence trap): call sequence, leaf path and literal.
 * @returns The lift input fields a trace gives.
 */
export function loadTrace(
  model: string,
  replace?: Readonly<{ seq: number; path: string; literal: number }>,
): TraceInput {
  const trace = JSON.parse(readFileSync(new URL(`trace-${model}.json`, fixtureDirectory), 'utf8')) as Trace;
  const memo = new Map<number, LiftNode>();
  const node = (reference: number | { c: number }): LiftExpression => {
    if (typeof reference !== 'number') {
      return reference.c;
    }
    const hit = memo.get(reference);
    if (hit) {
      return hit;
    }
    const raw = trace.nodes[String(reference)]!;
    let out: LiftNode;
    if (raw.op === 'param') {
      out = {
        value: raw.v,
        op: 'parameter',
        operands: [],
        label: `/${raw.name!}`,
      };
    } else {
      const op = traceOps[raw.op] ?? raw.op.replace(/^Math\./, '');
      out = {
        value: raw.v,
        op,
        operands: raw.a.map((operand) => node(operand)),
      };
    }
    memo.set(reference, out);
    return out;
  };
  const place = (args: unknown[], path: string, value: unknown): void => {
    const indices = [...path.matchAll(/\[(\d+)]/g)].map((match) => Number(match[1]));
    let at: unknown[] = args;
    for (const [k, index] of indices.entries()) {
      if (k === indices.length - 1) {
        at[index] = value;
      } else {
        at[index] ??= [];
        at = at[index] as unknown[];
      }
    }
  };
  const calls: TracedOperation[] = trace.calls.map((call) => {
    const args: unknown[] = [];
    for (const text of call.strings ?? []) {
      const [path, value] = text.split('=') as [string, string];
      place(args, path, value);
    }
    for (const leaf of call.leaves) {
      const literal = replace && replace.seq === call.seq && replace.path === leaf.path ? replace.literal : undefined;
      place(args, leaf.path, literal ?? (leaf.expr === undefined ? leaf.value : node(leaf.expr)));
    }
    return { op: call.name, args, site: `call ${call.seq}` };
  });
  // A drawing that is fused with its own mirror is used twice, so it is written twice.
  const operations = calls.flatMap((call, index) =>
    call.op === 'Drawing.mirror' ? [...calls.slice(0, index), call] : [call],
  );
  const slots: ScalarSlot[] = [];
  const structural: ScalarStructural[] = [];
  for (const [name, parameter] of Object.entries(trace.params)) {
    if (parameter.kind === 'number') {
      slots.push({
        name,
        pointer: `/${name}`,
        scale: 1,
        base: parameter.value as number,
        level: 'exact',
        reason: 'lifted',
      });
    } else {
      structural.push({ pointer: `/${name}`, reason: 'toggle' });
    }
  }
  const difference = (a: LiftExpression, b: LiftExpression): LiftExpression => ({
    value: (typeof a === 'number' ? a : a.value) - (typeof b === 'number' ? b : b.value),
    op: 'sub',
    operands: [a, b],
  });
  const guards: LiftScriptGuard[] = trace.guards.map((guard) => {
    const a = node(guard.a);
    const b = node(guard.b);
    const greater = guard.kind === '>' || guard.kind === '>=';
    // The outcome holds while this value stays above zero.
    const value = greater === guard.outcome ? difference(a, b) : difference(b, a);
    return { value, detail: `${guard.text} is ${String(guard.outcome)}` };
  });
  return { slots, structural, operations, guards, rules: replicadRules };
}

/**
 * The lift input of a model from its stored table and trace.
 * @param fixture - The model's tables.
 * @param trace - Its trace.
 * @returns The input.
 */
export function liftInputOf(fixture: ModelFixture, trace: TraceInput): LiftInput {
  return {
    table: fixture.table,
    shadows: fixture.shadows,
    parameterMaps: fixture.parameterMaps,
    interpreter: liftInterpreter,
    ...trace,
  };
}

/**
 * Slot values of a sample point: each slot's base, with the sample's moved parameters.
 * @param slots - The artifact's slots.
 * @param values - The sample's parameter values by name.
 * @returns The slot values in slot order.
 */
export function slotValuesOf(slots: readonly ScalarSlot[], values: Readonly<Record<string, number>>): Float64Array {
  return Float64Array.from(slots, (slot) => (values[slot.name] ?? slot.base / slot.scale) * slot.scale);
}
