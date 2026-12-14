// SPIKE(wgsl-field): S-03. A uniform write against the transient lane: zero shader modules and pipelines across 600
// updates, pixels that follow the value, and a commit that equals the last preview frame. Disposable evidence code.
/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, no-await-in-loop -- spike harness */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createFieldPresenter,
  planFieldPreview,
} from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import type {
  FieldPresenter,
  FieldProgram,
} from '#graphics/three/materials/field-presenter-node.spike.browser.test.js';
import {
  createPerspective,
  createStage,
  defaultValues,
  envelope,
  height,
  pixelRay,
  traceCpu,
  width,
  writeJson,
  writePng,
} from '#graphics/three/field-presenter-harness.spike.browser.test.js';
import type { Stage } from '#graphics/three/field-presenter-harness.spike.browser.test.js';

let stage: Stage;
let presenter: FieldPresenter;
const camera = createPerspective();
const summary: Record<string, unknown> = {};

beforeAll(async () => {
  stage = await createStage();
  stage.slab.visible = false;
  presenter = createFieldPresenter(envelope);
  stage.scene.add(presenter.mesh);
  // Warm up: the first frame compiles everything this scene needs.
  stage.render(camera);
  await stage.readLinear();
});

afterAll(async () => {
  await writeJson('s-03/evidence/summary.json', summary);
  presenter.dispose();
  stage.dispose();
});

const sha256 = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
};

/** What a kernel returns for new values: the same module, new `uniforms.values` and `uniforms.hash`. */
const commitEnvelope = async (values: Record<string, number>): Promise<FieldProgram> => ({
  ...envelope,
  uniforms: { ...envelope.uniforms, values, hash: await sha256(JSON.stringify(values)) },
});

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Bracket coverage by the CPU trace for one width; edge pixels (a covered pixel next to an uncovered one) are skipped. */
const coverage = (plateWidth: number): { covered: Uint8Array; edge: Uint8Array } => {
  const values = { ...defaultValues, width: plateWidth };
  const covered = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      covered[y * width + x] = traceCpu(pixelRay(camera, x, y), values) ? 1 : 0;
    }
  }
  const edge = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const other =
            covered[Math.min(Math.max(y + dy, 0), height - 1) * width + Math.min(Math.max(x + dx, 0), width - 1)];
          if (other !== covered[y * width + x]) {
            edge[y * width + x] = 1;
          }
        }
      }
    }
  }
  return { covered, edge };
};

it('should follow 600 width updates with uniform writes only: no shader module, no pipeline', async () => {
  const updates = 600;
  const before = { ...stage.instrumentation.counts };
  const frameMs: number[] = [];
  const planMs: number[] = [];
  const checks: Array<{ width: number; coveredCpu: number; coveredGpu: number; mismatch: number }> = [];
  const checkpoints = new Map<number, number>();
  for (let index = 0; index < updates; index++) {
    // A slider sweep 30..90..30 mm in 0.2 mm steps.
    const phase = index / (updates - 1);
    const plateWidth = Math.round((30 + 60 * (phase < 0.5 ? phase * 2 : 2 - phase * 2)) * 5) / 5;
    const planStarted = performance.now();
    const plan = planFieldPreview(envelope, { '/width': plateWidth });
    if (plan.lane !== 'uniforms') {
      throw new Error('Expected the uniform lane');
    }
    presenter.writeValues(plan.values);
    planMs.push(performance.now() - planStarted);
    const started = performance.now();
    stage.renderFrame(camera);
    await stage.instrumentation.device.queue.onSubmittedWorkDone();
    frameMs.push(performance.now() - started);
    if (index % 100 === 99 || index === 0) {
      checkpoints.set(index, plateWidth);
      const linear = await stage.readLinear();
      const { covered, edge } = coverage(plateWidth);
      let mismatch = 0;
      let coveredCpu = 0;
      let coveredGpu = 0;
      for (let pixel = 0; pixel < covered.length; pixel++) {
        // A covered pixel has a lit, opaque bracket; the cleared background is exactly zero.
        const gpu = linear[pixel * 4 + 3]! > 0.5 ? 1 : 0;
        coveredCpu += covered[pixel]!;
        coveredGpu += gpu;
        if (edge[pixel] === 0 && gpu !== covered[pixel]) {
          mismatch++;
        }
      }
      checks.push({ width: plateWidth, coveredCpu, coveredGpu, mismatch });
    }
  }
  const after = { ...stage.instrumentation.counts };
  const result = {
    updates,
    created: {
      shaderModules: after.shaderModules - before.shaderModules,
      renderPipelines: after.renderPipelines - before.renderPipelines,
      buffers: after.buffers - before.buffers,
    },
    writeBufferCallsPerUpdate: (after.writeBufferCalls - before.writeBufferCalls) / updates,
    writeBufferBytesPerUpdate: (after.writeBufferBytes - before.writeBufferBytes) / updates,
    planAndWriteMs: { median: median(planMs), max: Math.max(...planMs) },
    frameMsSoftware: { median: median(frameMs), max: Math.max(...frameMs) },
    checks,
    uncapturedErrors: stage.instrumentation.errors,
  };
  summary['uniformLane'] = result;
  await writeJson('s-03/evidence/uniform-lane.json', result);
  expect(result.created.shaderModules).toBe(0);
  expect(result.created.renderPipelines).toBe(0);
  expect(result.uncapturedErrors).toEqual([]);
  expect(checks.length).toBe(7);
  for (const check of checks) {
    expect(check.mismatch, JSON.stringify(check)).toBe(0);
  }
  // Coverage grows with the width.
  const byWidth = [...checks].sort((a, b) => a.width - b.width);
  expect(byWidth.at(-1)!.coveredGpu).toBeGreaterThan(byWidth[0]!.coveredGpu * 1.2);
});

it('should refuse the uniform lane for a structural parameter or a unit-bearing value', () => {
  expect(planFieldPreview(envelope, { '/width': 42, '/blend': 2 })).toEqual({
    lane: 'uniforms',
    values: { width: 42, blend: 2 },
  });
  expect(planFieldPreview(envelope, { '/width': 42, '/segments': 8 })).toEqual({
    lane: 'evaluate',
    structural: ['/segments'],
  });
  expect(planFieldPreview(envelope, { '/width': '20 in' })).toEqual({ lane: 'evaluate', structural: ['/width'] });
});

it('should show the committed artifact exactly as the last preview frame, without compiling', async () => {
  const last = { ...defaultValues, width: 74.4, blend: 2.5 };
  const plan = planFieldPreview(envelope, { '/width': last.width, '/blend': last.blend });
  if (plan.lane !== 'uniforms') {
    throw new Error('Expected the uniform lane');
  }
  presenter.writeValues(plan.values);
  stage.render(camera);
  const preview = {
    linear: await stage.readLinear(),
    depth: await stage.readDepth(),
    normal: await stage.readNormal(),
    display: await stage.readDisplay(),
  };
  await writePng('s-03/evidence/preview-last.png', preview.display);

  // "Commit": the kernel answers with a new envelope, same module.hash, new values. Reset the presenter first so the
  // equality below cannot come from stale uniforms.
  presenter.writeValues(envelope.uniforms.values);
  stage.render(camera);
  const reset = await stage.readLinear();
  const before = { ...stage.instrumentation.counts };
  const committed = await commitEnvelope(last);
  expect(committed.module.hash).toBe(presenter.moduleHash);
  expect(committed.uniforms.hash).not.toBe(envelope.uniforms.hash);
  presenter.adopt(JSON.parse(JSON.stringify(committed)) as FieldProgram);
  stage.render(camera);
  const commit = {
    linear: await stage.readLinear(),
    depth: await stage.readDepth(),
    normal: await stage.readNormal(),
    display: await stage.readDisplay(),
  };
  await writePng('s-03/evidence/commit.png', commit.display);
  const after = { ...stage.instrumentation.counts };
  const differing = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
    let count = 0;
    for (let index = 0; index < a.length; index++) {
      if (a[index] !== b[index]) {
        count++;
      }
    }
    return count;
  };
  const result = {
    values: last,
    differingValues: {
      linear: differing(preview.linear, commit.linear),
      depth: differing(preview.depth, commit.depth),
      normal: differing(preview.normal, commit.normal),
      display: differing(preview.display, commit.display),
    },
    negativeControlDifferingLinearValuesAgainstDefault: differing(preview.linear, reset),
    created: {
      shaderModules: after.shaderModules - before.shaderModules,
      renderPipelines: after.renderPipelines - before.renderPipelines,
    },
    differentHashRefused: (() => {
      try {
        presenter.adopt({ ...committed, module: { ...committed.module, hash: 'sha256:other' } });
        return false;
      } catch {
        return true;
      }
    })(),
    uncapturedErrors: stage.instrumentation.errors,
  };
  summary['commit'] = result;
  await writeJson('s-03/evidence/commit.json', result);
  expect(result.negativeControlDifferingLinearValuesAgainstDefault).toBeGreaterThan(1000);
  expect(result.differingValues).toEqual({ linear: 0, depth: 0, normal: 0, display: 0 });
  expect(result.created).toEqual({ shaderModules: 0, renderPipelines: 0 });
  expect(result.differentHashRefused).toBe(true);
  expect(result.uncapturedErrors).toEqual([]);
});

it('should quantify a stand-in for the transient lane against the uniform write', async () => {
  // Stand-in for `document.update({ parameters, transient: true })` with a kernel that returns the same module: a
  // worker builds the envelope JSON and both hashes and posts the string back; the host parses it, checks the
  // structure, compares `module.hash` and adopts. No XState, no React, no runtime client, no kernel evaluation.
  const workerSource = `
    const hex = (buffer) => 'sha256:' + [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
    let template;
    onmessage = async ({ data }) => {
      if (data.template) { template = data.template; postMessage('ready'); return; }
      const values = { ...template.uniforms.values, ...data.values };
      const encoder = new TextEncoder();
      const moduleHash = hex(await crypto.subtle.digest('SHA-256', encoder.encode(['tau.field/0', template.module.code, JSON.stringify(template.module.entries), JSON.stringify(template.uniforms.members)].join('\\0'))));
      const valuesHash = hex(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(values))));
      const program = { ...template, module: { ...template.module, hash: moduleHash }, uniforms: { ...template.uniforms, values, hash: valuesHash } };
      postMessage({ id: data.id, content: JSON.stringify(program) });
    };`;
  const worker = new Worker(URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' })));
  await new Promise<void>((resolve) => {
    worker.addEventListener('message', () => resolve(), { once: true });
    worker.postMessage({ template: envelope });
  });
  const roundTrip = async (values: Record<string, number>, id: number): Promise<string> =>
    new Promise((resolve) => {
      worker.addEventListener(
        'message',
        (event: MessageEvent<{ id: number; content: string }>) => resolve(event.data.content),
        { once: true },
      );
      worker.postMessage({ id, values });
    });
  const iterations = 100;
  const before = { ...stage.instrumentation.counts };
  const transient = { toArtifactMs: [] as number[], adoptMs: [] as number[], frameMs: [] as number[] };
  const uniformLane = { writeMs: [] as number[], frameMs: [] as number[] };
  let moduleHashOfWorker = '';
  let contentBytes = 0;
  for (let index = 0; index < iterations; index++) {
    const plateWidth = 30 + (index % 61);
    // Transient stand-in.
    let started = performance.now();
    const content = await roundTrip({ width: plateWidth }, index);
    transient.toArtifactMs.push(performance.now() - started);
    started = performance.now();
    const program = JSON.parse(content) as FieldProgram;
    if (program.version !== 0 || program.uniforms.members.length !== envelope.uniforms.members.length) {
      throw new Error('FIELD_PROGRAM_INVALID');
    }
    moduleHashOfWorker = program.module.hash;
    contentBytes = content.length;
    presenter.adopt({ ...program, module: { ...program.module, hash: presenter.moduleHash } });
    transient.adoptMs.push(performance.now() - started);
    started = performance.now();
    stage.renderFrame(camera);
    await stage.instrumentation.device.queue.onSubmittedWorkDone();
    transient.frameMs.push(performance.now() - started);
    // Uniform lane, same value.
    started = performance.now();
    const plan = planFieldPreview(envelope, { '/width': plateWidth + 0.5 });
    if (plan.lane === 'uniforms') {
      presenter.writeValues(plan.values);
    }
    uniformLane.writeMs.push(performance.now() - started);
    started = performance.now();
    stage.renderFrame(camera);
    await stage.instrumentation.device.queue.onSubmittedWorkDone();
    uniformLane.frameMs.push(performance.now() - started);
  }
  worker.terminate();
  const after = { ...stage.instrumentation.counts };
  const result = {
    iterations,
    envelopeBytes: contentBytes,
    workerRecomputedModuleHashEqualsContract: moduleHashOfWorker === envelope.module.hash,
    transientStandIn: {
      workerRoundTripBuildAndHashMs: {
        median: median(transient.toArtifactMs),
        max: Math.max(...transient.toArtifactMs),
      },
      parseCheckAdoptMs: { median: median(transient.adoptMs), max: Math.max(...transient.adoptMs) },
      frameMsSoftware: { median: median(transient.frameMs) },
    },
    uniformLane: {
      planAndWriteMs: { median: median(uniformLane.writeMs), max: Math.max(...uniformLane.writeMs) },
      frameMsSoftware: { median: median(uniformLane.frameMs) },
    },
    created: {
      shaderModules: after.shaderModules - before.shaderModules,
      renderPipelines: after.renderPipelines - before.renderPipelines,
    },
  };
  summary['transientStandIn'] = result;
  await writeJson('s-03/evidence/transient-stand-in.json', result);
  expect(result.created).toEqual({ shaderModules: 0, renderPipelines: 0 });
});
