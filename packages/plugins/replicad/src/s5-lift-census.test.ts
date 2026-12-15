// @vitest-environment node
/* oxlint-disable */
/**
 * Spike S5 (`s5-lift-census`) of research/brep-wgsl-field-rendering-blueprint.md. Disposable: never merged.
 *
 * Runs every Replicad example through the real kernel (in-process transport, esbuild bundler, compute reuse off so the
 * kernel installs no live tier) with a recording `OperationCache` installed through the fork's `setOperationCache`
 * seam, and writes one JSON trace per example and pass:
 *
 * - `record`: every routed operation runs; the recorder logs op, effect, receiver and result ids, an argument summary,
 *   finder argument positions, steps and element reads (sub-shapes user code took from a shape). Unrouted queries that
 *   read evaluated geometry (bounding boxes, measurements, curve and face point queries) are logged by wrapping their
 *   prototype members in this file (no library change).
 * - `dry`: every routed operation returns a recording stub and computes nothing; the stub records the calls made on
 *   it and throws when user code reads a value from it. A model "finishes" when the kernel touches main's returned
 *   value (main returned) or the evaluation succeeds.
 * - `perturb`: ladder examples only, one numeric parameter at a time scaled, traces compared structurally.
 *
 * Output: out/research/brep-wgsl-field-rendering-blueprint/s5/traces/<example>.<pass>.json
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import * as replicad from 'replicad';
import { replicadKernel } from '#replicad.kernel.js';

const exampleRoot = join(import.meta.dirname, '../../../../libs/tau-examples/src/kernels/replicad');
const outRoot = join(import.meta.dirname, '../../../../out/research/brep-wgsl-field-rendering-blueprint/s5');
const traceRoot = join(outRoot, 'traces');
mkdirSync(traceRoot, { recursive: true });

const only = process.env['S5_ONLY']?.split(',').filter(Boolean);
const passes = (process.env['S5_PASSES'] ?? 'record,dry,perturb').split(',');

// ---------------------------------------------------------------------------------------------------------------------
// Files: every file under kernels/replicad, so `../tau-brand.js` and `../lib/...` imports resolve.
// ---------------------------------------------------------------------------------------------------------------------
const textExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.svg', '.txt', '.md', '.css']);
const collectFiles = (root: string): Record<string, string | Uint8Array<ArrayBuffer>> => {
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (name.endsWith('.webp') || name.endsWith('.png')) continue;
      const rel = relative(root, path);
      const dot = name.lastIndexOf('.');
      const ext = dot === -1 ? '' : name.slice(dot);
      files[rel] = textExtensions.has(ext) ? readFileSync(path, 'utf8') : new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return files;
};
const files = collectFiles(exampleRoot);
const examples = readdirSync(exampleRoot)
  .filter((name) => statSync(join(exampleRoot, name)).isDirectory())
  .sort();

// ---------------------------------------------------------------------------------------------------------------------
// Object identity and argument summaries.
// ---------------------------------------------------------------------------------------------------------------------
let ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (value: object): number => {
  let id = ids.get(value);
  if (id === undefined) {
    id = nextId++;
    ids.set(value, id);
  }
  return id;
};
const stubTag = Symbol('s5-stub');
type Summary = unknown;
const summarize = (value: unknown, depth = 0): Summary => {
  if (value === null || value === undefined) return value ?? null;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? Math.round((value as number) * 1e6) / 1e6 : String(value);
  if (t === 'string') return (value as string).length > 80 ? `${(value as string).slice(0, 80)}…` : value;
  if (t === 'boolean') return value;
  if (t === 'function') {
    if ((value as any)[stubTag]) return { stub: (value as any)[stubTag] };
    const source = Function.prototype.toString.call(value).replace(/\s+/g, ' ');
    return { fn: source.length > 160 ? `${source.slice(0, 160)}…` : source };
  }
  if (t !== 'object') return String(value);
  if ((value as any)[stubTag]) return { stub: (value as any)[stubTag] };
  if (Array.isArray(value)) {
    if (depth > 2) return { array: value.length };
    const items = value.slice(0, 24).map((item) => summarize(item, depth + 1));
    return value.length > 24 ? [...items, { more: value.length - 24 }] : items;
  }
  const ctor = (value as object).constructor?.name;
  if (ctor && ctor !== 'Object') {
    return { ref: idOf(value as object), cls: ctor };
  }
  if (depth > 2) return { object: Object.keys(value as object).length };
  const out: Record<string, Summary> = {};
  for (const [key, item] of Object.entries(value as object).slice(0, 16)) out[key] = summarize(item, depth + 1);
  return out;
};

// ---------------------------------------------------------------------------------------------------------------------
// Caller attribution from the stack: user code is the bundled module (data or blob URL, or a vm script).
// ---------------------------------------------------------------------------------------------------------------------
const skipFrame = (line: string): boolean =>
  line.includes('s5-lift-census') ||
  line.includes('@taulabs/replicad') ||
  line.includes('@taulabs+replicad') ||
  line.includes('node:internal') ||
  line.includes('<anonymous>') === false && line.trim() === 'at new Promise' ||
  line.includes('/replicad/dist/');
const kernelFrame = (line: string): boolean =>
  /packages\/(plugins|runtime|core)\//.test(line) || line.includes('node_modules');
let stackSamples: string[][] = [];
const callerOf = (): { caller: 'user' | 'kernel' | 'unknown'; frame?: string } => {
  const saved = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const stack = (new Error().stack ?? '').split('\n').slice(1);
  Error.stackTraceLimit = saved;
  if (stackSamples.length < 6) stackSamples.push(stack.slice(0, 14));
  for (const line of stack) {
    if (skipFrame(line)) continue;
    if (kernelFrame(line)) return { caller: 'kernel', frame: line.trim().slice(0, 160) };
    return { caller: 'user', frame: line.trim().slice(0, 160) };
  }
  return { caller: 'unknown' };
};

// ---------------------------------------------------------------------------------------------------------------------
// The recording cache.
// ---------------------------------------------------------------------------------------------------------------------
type Entry = Record<string, unknown> & { seq: number; kind: string };
let entries: Entry[] = [];
let seq = 0;
let depth = 0;
let parents: number[] = [];
let mode: 'record' | 'dry' = 'record';
let dryState = { mainReturned: false, userValueReads: [] as Array<Record<string, unknown>> };
let inQuery = 0;

const push = (entry: Omit<Entry, 'seq'>): Entry => {
  const full = { seq: ++seq, ...entry } as Entry;
  if (parents.length > 0) full['parent'] = parents[parents.length - 1];
  entries.push(full);
  return full;
};

class DryRunValueRead extends Error {}

/** A stub for a routed result in the dry run: records calls on it, refuses value reads. */
const makeStub = (origin: string, ownerSeq: number): any => {
  const label = `${origin}#${ownerSeq}`;
  const target = function () {} as any;
  const handler: ProxyHandler<any> = {
    get(_t, prop) {
      if (prop === stubTag) return label;
      if (prop === 'then') return undefined; // not thenable: `await stub` yields the stub
      if (prop === Symbol.toPrimitive || prop === 'valueOf' || prop === 'toString' || prop === Symbol.iterator) {
        const { caller, frame } = callerOf();
        if (caller === 'kernel') dryState.mainReturned = true;
        return () => {
          if (caller === 'user') dryState.userValueReads.push({ stub: label, read: String(prop), frame });
          throw new DryRunValueRead(`dry run: value read ${String(prop)} on ${label}`);
        };
      }
      if (prop === 'length' || prop === 'constructor' || prop === 'prototype') {
        const { caller } = callerOf();
        if (caller === 'kernel') dryState.mainReturned = true;
      }
      const { caller, frame } = callerOf();
      if (caller === 'kernel') {
        dryState.mainReturned = true;
      }
      const member = `${String(prop)}`;
      // A member read: a method call or a property value. Calls record an operation; reads return a stub too.
      const memberStub = new Proxy(function () {} as any, {
        get(_t2, p2) {
          if (p2 === stubTag) return `${label}.${member}`;
          return handler.get!(_t, p2, undefined);
        },
        apply(_t2, _this, args) {
          const entry = push({
            kind: 'stubcall',
            op: member,
            recv: label,
            args: summarize(args),
            caller,
            frame,
          });
          return makeStub(member, entry.seq);
        },
      });
      return memberStub;
    },
    apply(_t, _this, args) {
      const entry = push({ kind: 'stubcall', op: '(call)', recv: label, args: summarize(args) });
      return makeStub('(call)', entry.seq);
    },
    set() {
      return true;
    },
    has() {
      return false;
    },
    getPrototypeOf() {
      return Object.prototype;
    },
  };
  return new Proxy(target, handler);
};

const recorder: replicad.OperationCache = {
  operation<T>(request: replicad.OperationRequest<T>): T {
    const { caller, frame } = callerOf();
    const receiver = request.receiver as any;
    const entry = push({
      kind: 'op',
      op: request.op,
      effect: request.effect,
      recv: receiver === undefined ? undefined : summarize(receiver),
      args: summarize(request.args),
      finderArgs: request.finderArgs,
      builder: request.returnsBuilder || undefined,
      caller,
      frame: caller === 'user' ? undefined : frame,
    });
    if (mode === 'dry') {
      return makeStub(request.op, entry.seq) as T;
    }
    parents.push(entry.seq);
    depth += 1;
    try {
      const result = request.compute();
      entry['result'] = summarize(result);
      return result;
    } catch (error) {
      entry['error'] = String(error).slice(0, 300);
      throw error;
    } finally {
      depth -= 1;
      parents.pop();
    }
  },
  step<T>(request: replicad.OperationStep<T>): T {
    let values: unknown;
    try {
      values = summarize(request.values());
    } catch (error) {
      values = { error: String(error).slice(0, 200) };
    }
    push({ kind: 'step', op: request.op, recv: request.receiver ? summarize(request.receiver) : undefined, values });
    return request.compute();
  },
  elements(owner, kind, elements, ordinals) {
    const { caller } = callerOf();
    let ords: readonly number[] | undefined;
    try {
      ords = ordinals();
    } catch {
      ords = undefined;
    }
    push({
      kind: 'elements',
      op: `elements:${kind}`,
      recv: summarize(owner),
      count: elements.length,
      ordinals: ords?.slice(0, 32),
      caller,
    });
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Unrouted queries that read evaluated geometry: wrapped on their prototypes while the recorder is installed.
// ---------------------------------------------------------------------------------------------------------------------
const lib = replicad as unknown as Record<string, any>;
const queryTargets: Array<[string, any, string[]]> = [
  ['Shape', lib['Shape'], ['boundingBox', 'isSame', 'isEqual', 'edges', 'faces', 'wires', 'solids', 'hashCode', 'mesh', 'meshEdges']],
  ['_1DShape', lib['_1DShape'], ['startPoint', 'endPoint', 'pointAt', 'tangentAt', 'length', 'isClosed', 'geomType', 'curve']],
  ['Face', lib['Face'], ['center', 'normalAt', 'pointOnSurface', 'uvCoordinates', 'geomType', 'UVBounds', 'surface']],
  ['BoundingBox', lib['BoundingBox'], ['bounds', 'center', 'width', 'height', 'depth', 'isOut']],
  ['Drawing', lib['Drawing'], ['boundingBox']],
  ['Blueprint', lib['Blueprint'], ['boundingBox', 'isInside', 'intersects', 'firstPoint', 'lastPoint']],
  ['Blueprints', lib['Blueprints'], ['boundingBox']],
  ['CompoundBlueprint', lib['CompoundBlueprint'], ['boundingBox']],
  ['BoundingBox2d', lib['BoundingBox2d'], ['bounds', 'center', 'width', 'height', 'isOut', 'containsPoint']],
  ['DistanceTool', lib['DistanceTool'], ['distanceBetween']],
  ['DistanceQuery', lib['DistanceQuery'], ['distanceTo']],
  ['Curve', lib['Curve'], ['startPoint', 'endPoint', 'pointAt', 'tangentAt']],
];
const physical = ['LinearPhysicalProperties', 'SurfacePhysicalProperties', 'VolumePhysicalProperties'];
const restores: Array<() => void> = [];
const wrapQueries = (): void => {
  const wrapOne = (label: string, proto: any, key: string): void => {
    let owner = proto;
    let descriptor: PropertyDescriptor | undefined;
    while (owner && !(descriptor = Object.getOwnPropertyDescriptor(owner, key))) owner = Object.getPrototypeOf(owner);
    if (!descriptor || owner !== proto) {
      if (!descriptor) return;
    }
    const record = (kind: 'get' | 'call'): void => {
      if (depth > 0 || inQuery > 0 || mode === 'dry') return;
      const { caller, frame } = callerOf();
      if (caller !== 'user') return;
      push({ kind: 'query', op: `${label}.${key}`, access: kind, frame });
    };
    const patched: PropertyDescriptor = { ...descriptor };
    if (typeof descriptor.value === 'function') {
      const original = descriptor.value;
      patched.value = function (this: unknown, ...args: unknown[]) {
        record('call');
        inQuery += 1;
        try {
          return original.apply(this, args);
        } finally {
          inQuery -= 1;
        }
      };
    } else if (descriptor.get) {
      const getter = descriptor.get;
      patched.get = function (this: unknown) {
        record('get');
        inQuery += 1;
        try {
          return getter.call(this);
        } finally {
          inQuery -= 1;
        }
      };
    } else return;
    Object.defineProperty(proto, key, patched);
    restores.push(() => Object.defineProperty(proto, key, descriptor!));
  };
  for (const [label, cls, keys] of queryTargets) {
    if (!cls?.prototype) continue;
    for (const key of keys) wrapOne(label, cls.prototype, key);
  }
  for (const name of physical) {
    const cls = lib[name];
    if (!cls?.prototype) continue;
    for (const key of ['volume', 'area', 'length', 'centerOfMass']) wrapOne(name, cls.prototype, key);
  }
};
const unwrapQueries = (): void => {
  restores.reverse().forEach((restore) => restore());
  restores.length = 0;
};

// ---------------------------------------------------------------------------------------------------------------------
// Runtime.
// ---------------------------------------------------------------------------------------------------------------------
const client = createRuntimeClient({
  transport: inProcessTransport({
    runtime: defineRuntime({
      kernels: [replicadKernel({ wasm: 'single', computeReuse: false })],
      bundlers: [esbuildBundler()],
    }),
    fileSystem: fromMemoryFs(files),
    compute: { mode: 'memory' },
  }),
});

type RunResult = {
  example: string;
  pass: string;
  params?: Record<string, unknown>;
  success: boolean;
  issues?: unknown;
  ms: number;
  entries: Entry[];
  dry?: typeof dryState;
  description?: unknown;
  stackSamples?: string[][];
};

const runOnce = async (
  example: string,
  pass: 'record' | 'dry',
  parameters?: Record<string, unknown>,
): Promise<RunResult> => {
  entries = [];
  seq = 0;
  parents = [];
  depth = 0;
  ids = new WeakMap();
  nextId = 1;
  stackSamples = [];
  mode = pass;
  dryState = { mainReturned: false, userValueReads: [] };
  let description: unknown;
  const started = performance.now();
  const previous = replicad.setOperationCache(recorder);
  wrapQueries();
  let success = false;
  let issues: unknown;
  try {
    const document = client.open({
      source: { path: `${example}/main.ts` },
      ...(parameters ? { parameters } : {}),
      watch: false,
    });
    document.on('described', (value) => {
      description = value;
    });
    try {
      const outcome = (await document.evaluation()) as any;
      success = Boolean(outcome?.evaluation?.success);
      if (!success) issues = outcome?.evaluation?.issues ?? outcome;
    } catch (error) {
      issues = String(error);
    } finally {
      document.close();
    }
  } finally {
    unwrapQueries();
    replicad.setOperationCache(previous);
  }
  return {
    example,
    pass,
    params: parameters,
    success,
    issues: issues === undefined ? undefined : JSON.parse(JSON.stringify(issues, (_k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 20000) || 'null'),
    ms: Math.round(performance.now() - started),
    entries: entries.slice(),
    dry: pass === 'dry' ? dryState : undefined,
    description,
    stackSamples: stackSamples.slice(0, 3),
  };
};

const write = (name: string, value: unknown): void => {
  writeFileSync(join(traceRoot, name), JSON.stringify(value, null, 1));
};

const ladder = new Set([
  'hollow-box',
  't-slot-rail',
  'ibeam',
  'lego',
  'gridfinity-box',
  'drinking-glass',
  'bottle',
  'wavy-vase',
  'helical-gear',
  'bench-vise',
  'spur-gearbox',
  'six-axis-arm',
  'heat-exchanger',
  'v8-engine',
]);

/** Numeric defaults from the described parameter manifest, if any. */
const numericDefaults = (description: any): Record<string, number> => {
  const found: Record<string, number> = {};
  const visit = (node: any, path: string[]): void => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.default === 'number' && path.length > 0) {
      found[path.join('.')] = node.default;
    }
    if (node.properties && typeof node.properties === 'object') {
      for (const [key, child] of Object.entries(node.properties)) visit(child, [...path, key]);
    }
  };
  const manifest = description?.parameters;
  visit(manifest?.jsonSchema ?? manifest?.schema ?? manifest, []);
  return found;
};
const defaultValues = (description: any): Record<string, unknown> | undefined => {
  const manifest = description?.parameters;
  return manifest?.defaultParameters ?? manifest?.defaults ?? manifest?.values;
};

describe('s5 lift census', () => {
  for (const example of examples) {
    if (only && !only.includes(example)) continue;
    it(example, { timeout: 900_000 }, async () => {
      if (!(`${example}/main.ts` in files)) {
        write(`${example}.record.json`, { example, pass: 'record', success: false, issues: 'no main.ts entry', entries: [] });
        return;
      }
      let recordResult: RunResult | undefined;
      if (passes.includes('record') || passes.includes('perturb')) {
        recordResult = await runOnce(example, 'record');
        write(`${example}.record.json`, recordResult);
      }
      if (passes.includes('dry')) {
        write(`${example}.dry.json`, await runOnce(example, 'dry'));
      }
      if (passes.includes('perturb') && ladder.has(example) && recordResult?.success) {
        const numeric = numericDefaults(recordResult.description);
        const base = defaultValues(recordResult.description);
        const perturbations: Array<Record<string, unknown>> = [];
        for (const [key, value] of Object.entries(numeric).slice(0, Number(process.env['S5_PERTURB_MAX'] ?? 24))) {
          const changed = Number.isInteger(value) && Math.abs(value) < 50 ? value + 1 : value * 1.1 + (value === 0 ? 1 : 0);
          const parameters = structuredClone(base ?? {}) as Record<string, any>;
          const path = key.split('.');
          let cursor = parameters;
          for (const part of path.slice(0, -1)) cursor = cursor[part] ??= {};
          cursor[path.at(-1)!] = changed;
          const result = await runOnce(example, 'record', parameters);
          perturbations.push({ key, from: value, to: changed, success: result.success, issues: result.issues, entries: result.entries });
        }
        write(`${example}.perturb.json`, { example, numeric, base, perturbations });
      }
    });
  }
});
