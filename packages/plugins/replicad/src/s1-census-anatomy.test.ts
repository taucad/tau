// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- builds run in order: each one replaces the last. */
/**
 * Spike S1 (brep-wgsl-field-rendering-blueprint, wave 1): face census and edit anatomy.
 *
 * Disposable research harness, not a product test. It is skipped unless S1_EXAMPLE is set, so a normal suite run
 * never picks it up. One example per process (the shell driver loops), so the WebAssembly heap of one model never
 * carries into the next and a crash loses one row only.
 *
 * - S1_MODE=census: one build at default parameters; the render hook walks the delivered shapes (the exact handle the
 *   kernel would mesh) and records faces by GeomAbs surface type, area by type, trim (pcurve) types, 3D edge types and
 *   edge count, before the real render runs.
 * - S1_MODE=timing: one cold build then S1_EDITS parameter edits of S1_PARAM by S1_STEP, through the real in-process
 *   runtime (bundle, execute, run main, mesh, GLB). Phases come from the kernel's own telemetry spans. S1_REUSE=off
 *   turns compute reuse (the live tier and mesh memo) off. After each render, a topology signature is taken (counted
 *   separately; it is not part of any phase).
 *
 * Output: one JSON file per run in S1_OUT.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { it } from 'vitest';
import { esbuildBundler } from '@taucad/esbuild';
import { asKnownArtifact, createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';
import * as replicad from 'replicad';
import { replicadKernel } from '#replicad.kernel.js';

const example = process.env['S1_EXAMPLE'];
const mode = process.env['S1_MODE'] ?? 'census';
const outDirectory = process.env['S1_OUT'] ?? '/tmp/s1';
const examplesRoot = new URL('../../../../libs/tau-examples/src/kernels/replicad/', import.meta.url).pathname;
const definitionSymbol = Symbol.for('@taucad/runtime/plugin-definition');

type AnyRecord = Record<string, unknown>;
type Captured = { shapes: Array<{ shape: unknown; name?: string }> };

const textExtensions = new Set(['ts', 'tsx', 'js', 'jsx', 'json', 'md', 'txt', 'svg', 'sysml', 'csv']);

/** Every file of the example, at `<example>/<path>`, plus the shared `tau-brand.ts` one level up. */
const loadFiles = (name: string): Record<string, string | Uint8Array<ArrayBuffer>> => {
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {};
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'thumbnail.webp' || entry.name === 'node_modules') {
        continue;
      }
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const relativePath = relative(examplesRoot, full);
      const extension = entry.name.split('.').at(-1) ?? '';
      files[relativePath] = textExtensions.has(extension)
        ? readFileSync(full, 'utf8')
        : new Uint8Array(readFileSync(full));
    }
  };
  walk(join(examplesRoot, name));
  files['tau-brand.ts'] = readFileSync(join(examplesRoot, 'tau-brand.ts'), 'utf8');
  return files;
};

/** The replicad kernel plugin with its render hook wrapped so the delivered handle is visible to the harness. */
const instrumentedKernel = (
  options: AnyRecord,
  onRender: { before?: (handle: Captured) => void; after?: (handle: Captured) => void },
) => {
  const plugin = replicadKernel({ wasm: 'single', ...options }) as unknown as AnyRecord;
  const load = plugin[definitionSymbol as unknown as string] as () => Promise<AnyRecord>;
  const copy: AnyRecord = { ...plugin };
  Object.defineProperty(copy, definitionSymbol, {
    value: async () => {
      const definition = await load();
      const render = definition['render'] as (input: AnyRecord, ...rest: unknown[]) => Promise<unknown>;
      return {
        ...definition,
        async render(input: AnyRecord, ...rest: unknown[]) {
          const handle = input['handle'] as Captured;
          if (input['view'] !== 'drawing') {
            onRender.before?.(handle);
          }
          const result = await render(input, ...rest);
          if (input['view'] !== 'drawing') {
            onRender.after?.(handle);
          }
          return result;
        },
      };
    },
    enumerable: false,
  });
  return copy as unknown as ReturnType<typeof replicadKernel>;
};

type ShapeLike = {
  faces: Array<{ wrapped: unknown; geomType: string; edges: Array<{ wrapped: unknown }> }>;
  edges: Array<{ wrapped: unknown; geomType: string }>;
  wrapped: unknown;
};
const isShape3d = (value: unknown): value is ShapeLike =>
  typeof value === 'object' && value !== null && 'faces' in value && 'wrapped' in value;

const add = (record: Record<string, number>, key: string, value = 1): void => {
  record[key] = (record[key] ?? 0) + value;
};

const reverseEnum = (enumeration: Record<string, unknown>): Map<unknown, string> =>
  new Map(Object.entries(enumeration).map(([key, value]) => [value, key.replace(/^GeomAbs_/, '')]));

/** Full census of the delivered shapes. */
const census = (handle: Captured): AnyRecord => {
  const started = performance.now();
  // oxlint-disable-next-line typescript/no-explicit-any -- the embind surface is untyped here.
  const oc = replicad.getOC() as any;
  const curveTypes = reverseEnum(oc.GeomAbs_CurveType);
  const surfaceTypes = reverseEnum(oc.GeomAbs_SurfaceType);
  const entries: AnyRecord[] = [];
  const totals = {
    faces: 0,
    edges: 0,
    area: 0,
    facesByType: {} as Record<string, number>,
    areaByType: {} as Record<string, number>,
    trimsByType: {} as Record<string, number>,
    edgeCurvesByType: {} as Record<string, number>,
    basisCurvesByType: {} as Record<string, number>,
    offsetBasisByType: {} as Record<string, number>,
    bspline: { faces: 0, maxUDegree: 0, maxVDegree: 0, maxPoles: 0, totalPoles: 0, rational: 0 },
    errors: [] as string[],
  };
  for (const [index, entry] of handle.shapes.entries()) {
    const { shape } = entry;
    if (!isShape3d(shape)) {
      entries.push({ index, name: entry.name, skipped: 'not a 3D shape' });
      continue;
    }
    const facesByType: Record<string, number> = {};
    const areaByType: Record<string, number> = {};
    let faceCount = 0;
    let area = 0;
    for (const face of shape.faces) {
      faceCount += 1;
      let type = 'UNKNOWN';
      try {
        type = face.geomType;
      } catch (error) {
        totals.errors.push(`geomType: ${String(error)}`);
      }
      add(facesByType, type);
      add(totals.facesByType, type);
      let faceArea = 0;
      try {
        faceArea = replicad.measureArea(face as never);
      } catch (error) {
        totals.errors.push(`area: ${String(error)}`);
      }
      area += faceArea;
      add(areaByType, type, faceArea);
      add(totals.areaByType, type, faceArea);
      // Surface details for swept, offset and spline faces.
      if (type === 'EXTRUSION_SURFACE' || type === 'REVOLUTION_SURFACE' || type === 'OFFSET_SURFACE' || type === 'BSPLINE_SURFACE' || type === 'BEZIER_SURFACE') {
        const adaptor = new oc.BRepAdaptor_Surface(face.wrapped, false);
        try {
          if (type === 'EXTRUSION_SURFACE' || type === 'REVOLUTION_SURFACE') {
            const basis = adaptor.BasisCurve();
            add(totals.basisCurvesByType, `${type}:${curveTypes.get((typeof basis.GetType === 'function' ? basis : basis.get()).GetType()) ?? 'unknown'}`);
          } else if (type === 'OFFSET_SURFACE') {
            const basis = adaptor.BasisSurface();
            add(totals.offsetBasisByType, surfaceTypes.get((typeof basis.GetType === 'function' ? basis : basis.get()).GetType()) ?? 'unknown');
          } else {
            const uDegree = adaptor.UDegree();
            const vDegree = adaptor.VDegree();
            const poles = adaptor.NbUPoles() * adaptor.NbVPoles();
            totals.bspline.faces += 1;
            totals.bspline.maxUDegree = Math.max(totals.bspline.maxUDegree, uDegree);
            totals.bspline.maxVDegree = Math.max(totals.bspline.maxVDegree, vDegree);
            totals.bspline.maxPoles = Math.max(totals.bspline.maxPoles, poles);
            totals.bspline.totalPoles += poles;
            if (adaptor.IsURational() || adaptor.IsVRational()) {
              totals.bspline.rational += 1;
            }
          }
        } catch (error) {
          totals.errors.push(`surface detail ${type}: ${String(error).slice(0, 120)}`);
        } finally {
          adaptor.delete();
        }
      }
      // Trim curves: the pcurve of every edge of the face, in the face's parameter space.
      for (const edge of face.edges) {
        let trim = 'NO_PCURVE';
        try {
          const curve = new oc.BRepAdaptor_Curve2d(edge.wrapped, face.wrapped);
          try {
            trim = curveTypes.get(curve.GetType()) ?? 'unknown';
          } finally {
            curve.delete();
          }
        } catch {
          // No pcurve on this face.
        }
        add(totals.trimsByType, trim);
      }
    }
    let edgeCount = 0;
    for (const edge of shape.edges) {
      edgeCount += 1;
      let type = 'UNKNOWN';
      try {
        type = edge.geomType;
      } catch (error) {
        totals.errors.push(`edge geomType: ${String(error)}`);
      }
      add(totals.edgeCurvesByType, type);
    }
    totals.faces += faceCount;
    totals.edges += edgeCount;
    totals.area += area;
    entries.push({ index, name: entry.name, faces: faceCount, edges: edgeCount, area, facesByType, areaByType });
  }
  totals.errors = [...new Set(totals.errors)].slice(0, 20);
  return { ...totals, entries, censusMs: performance.now() - started };
};

/** Topology signature: per entry, face count, edge count and the ordered face type list, hashed. */
const signature = (handle: Captured): { faces: number; edges: number; hash: string; ms: number } => {
  const started = performance.now();
  const hash = createHash('sha256');
  let faces = 0;
  let edges = 0;
  for (const { shape } of handle.shapes) {
    if (!isShape3d(shape)) {
      continue;
    }
    const types = shape.faces.map((face) => face.geomType);
    const edgeCount = shape.edges.length;
    faces += types.length;
    edges += edgeCount;
    hash.update(`${types.length}/${edgeCount}:${types.join(',')};`);
  }
  return { faces, edges, hash: hash.digest('hex').slice(0, 16), ms: performance.now() - started };
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

it.skipIf(!example)(`s1 ${mode} ${example ?? ''}`, { timeout: 3_600_000 }, async () => {
  const name = example!;
  mkdirSync(outDirectory, { recursive: true });
  const files = loadFiles(name);
  const reuse = process.env['S1_REUSE'] !== 'off';
  let captured: AnyRecord | undefined;
  let lastSignature: ReturnType<typeof signature> | undefined;
  const kernel = instrumentedKernel(reuse ? {} : { computeReuse: false }, {
    before(handle) {
      if (mode === 'census' && !captured) {
        captured = census(handle);
      }
    },
    after(handle) {
      if (mode === 'timing') {
        lastSignature = signature(handle);
      }
    },
  });
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [kernel], bundlers: [esbuildBundler()] }),
      fileSystem: fromMemoryFs(files),
      compute: { mode: 'memory' },
    }),
  });
  const spans: Array<{ name: string; duration: number; detail?: AnyRecord }> = [];
  client.on('telemetry', (batch) => {
    for (const entry of batch.entries) {
      spans.push({ name: entry.name, duration: entry.duration, detail: entry.detail });
    }
  });
  const document = client.open({ source: { path: `${name}/${process.env['S1_ENTRY'] ?? 'main.ts'}` }, parameters: {}, watch: false });
  let defaults: AnyRecord | undefined;
  document.on('described', (description) => {
    if (description.success) {
      defaults = description.parameters.defaults as AnyRecord;
    }
  });
  const view = document.view('model', { content: { includeEdges: true } } as never);
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
  };
  type Build = AnyRecord;
  const builds: Build[] = [];
  const runBuild = async (label: string, parameters?: AnyRecord): Promise<Build> => {
    const before = spans.length;
    lastSignature = undefined;
    const started = performance.now();
    let outcome;
    if (parameters) {
      await document.update({ parameters });
    }
    outcome = await view.rendering();
    const wallMs = performance.now() - started;
    await settle();
    const mine = spans.slice(before);
    const byName: Record<string, number> = {};
    for (const span of mine) {
      add(byName, span.name, span.duration);
    }
    const runMain = mine.find((span) => span.name === 'replicad.run-main');
    const renderOutput = mine.find((span) => span.name === 'replicad.render-output');
    const result: Build = {
      label,
      parameters,
      wallMs,
      success: !outcome.superseded && outcome.rendering.success,
      spans: byName,
      spanCount: mine.length,
      runMainDetail: runMain?.detail,
      renderOutputDetail: renderOutput?.detail,
      signature: lastSignature,
    };
    if (!outcome.superseded && outcome.rendering.success) {
      const artifact = asKnownArtifact(outcome.rendering.artifact);
      if (artifact && typeof artifact.content !== 'string') {
        result['glbBytes'] = artifact.content.byteLength;
      }
    } else {
      result['error'] = JSON.stringify(outcome).slice(0, 3000);
    }
    builds.push(result);
    return result;
  };

  const record: AnyRecord = {
    example: name,
    mode,
    reuse,
    node: process.version,
    startedAt: new Date().toISOString(),
  };
  try {
    const cold = await runBuild('cold');
    record['defaults'] = defaults;
    if (mode === 'census') {
      record['census'] = captured;
    } else if (cold['success']) {
      const parameter = process.env['S1_PARAM']!;
      const step = Number(process.env['S1_STEP'] ?? '1');
      const edits = Number(process.env['S1_EDITS'] ?? '10');
      const start = Number(defaults?.[parameter] ?? Number.NaN);
      record['edit'] = { parameter, step, edits, start };
      if (!Number.isFinite(start)) {
        throw new TypeError(`Parameter ${parameter} has no numeric default (${JSON.stringify(defaults)})`);
      }
      for (let index = 1; index <= edits; index += 1) {
        const value = Number((start + step * index).toFixed(6));
        await runBuild(`edit ${index}`, { [parameter]: value });
      }
      const coldSignature = (cold['signature'] as { hash: string; faces: number } | undefined) ?? undefined;
      for (const build of builds.slice(1)) {
        const sig = build['signature'] as { hash: string; faces: number } | undefined;
        build['topology'] = sig && coldSignature ? (sig.hash === coldSignature.hash ? 'preserving' : sig.faces === coldSignature.faces ? 'changing (same face count)' : 'changing') : 'unknown';
      }
      const phaseNames = [...new Set(builds.slice(1).flatMap((build) => Object.keys(build['spans'] as AnyRecord)))];
      record['editMedians'] = Object.fromEntries(
        [
          ['wallMs', median(builds.slice(1).map((build) => build['wallMs'] as number))],
          ['signatureMs', median(builds.slice(1).map((build) => (build['signature'] as { ms: number } | undefined)?.ms ?? 0))],
          ...phaseNames.map((phase) => [phase, median(builds.slice(1).map((build) => (build['spans'] as Record<string, number>)[phase] ?? 0))]),
        ],
      );
    }
  } catch (error) {
    record['error'] = error instanceof Error ? `${error.message}\n${error.stack ?? ''}`.slice(0, 3000) : String(error);
  } finally {
    record['builds'] = builds;
    record['finishedAt'] = new Date().toISOString();
    const suffix = mode === 'timing' ? `-${reuse ? 'reuse' : 'noreuse'}-${process.env['S1_REP'] ?? '1'}` : '';
    writeFileSync(join(outDirectory, `${mode}-${name}${suffix}.json`), `${JSON.stringify(record, null, 2)}\n`);
    view.close();
    document.close();
    await client.shutdown();
  }
});
