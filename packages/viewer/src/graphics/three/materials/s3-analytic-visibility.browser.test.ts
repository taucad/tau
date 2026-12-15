/* oxlint-disable -- S3 spike (disposable, never merged): research harness, not production code. */
/**
 * Spike S3 `s3-analytic-visibility` of the BRep WGSL field rendering blueprint. Three presenters of one hand-written
 * Appendix A face table on the software WebGPU adapter, in raw WebGPU inside the viewer's browser harness:
 *   B1 skip-linked hierarchy traced in one proxy box, B2 instanced per-face proxy boxes with an exact per-pixel hit,
 *   F0 the same table through `field(p)` under contract v0 (`rgba8unorm` texels, the presenter's own march glue from
 *   `createFieldTraceSource`), plus a grid mesh of the same faces. Measured against a float64 CPU ray cast.
 * Code under out/research/brep-wgsl-field-rendering-blueprint/s3/. Results are written next to it.
 */
import { expect, inject, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createFieldProgram } from '@taucad/field-core';
import { createFieldTraceSource } from '#graphics/three/materials/field-trace.js';
import { maxSectionPieces } from '#graphics/section-cuts.js';
import * as T from '../../../../../../out/research/brep-wgsl-field-rendering-blueprint/s3/table.ts';
import * as S from '../../../../../../out/research/brep-wgsl-field-rendering-blueprint/s3/wgsl.ts';

const outDir = '../../out/research/brep-wgsl-field-rendering-blueprint/s3/results';
const env: Record<string, string | undefined> = (inject as any)('s3Env') ?? {};
const phases: string[] = String(env.phases ?? 'compile,correct,timing,growth,swaps').split(',');

type Key = 'modules' | 'renderPipelines' | 'computePipelines' | 'bindGroups' | 'textures' | 'buffers';
const counts: Record<Key, number> = { modules: 0, renderPipelines: 0, computePipelines: 0, bindGroups: 0, textures: 0, buffers: 0 };
const wrapCounters = (): void => {
  const proto = (globalThis as any).GPUDevice.prototype;
  const pairs: Array<[string, Key]> = [
    ['createShaderModule', 'modules'],
    ['createRenderPipeline', 'renderPipelines'],
    ['createRenderPipelineAsync', 'renderPipelines'],
    ['createComputePipeline', 'computePipelines'],
    ['createComputePipelineAsync', 'computePipelines'],
    ['createBindGroup', 'bindGroups'],
    ['createTexture', 'textures'],
    ['createBuffer', 'buffers'],
  ];
  for (const [name, key] of pairs) {
    const original = proto[name];
    if (original.__s3) continue;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      counts[key]++;
      return original.apply(this, args);
    };
    (wrapped as any).__s3 = true;
    proto[name] = wrapped;
  }
};

const writeJson = (name: string, value: unknown) => commands.writeFile(`${outDir}/${name}`, JSON.stringify(value, null, 2));
const log: string[] = [];
const note = async (line: string) => {
  log.push(`${new Date().toISOString()} ${line}`);
  await commands.writeFile(`${outDir}/log.txt`, log.join('\n'));
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};
const maxOf = (xs: number[]) => xs.reduce((m, x) => (x > m ? x : m), -Infinity);
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
};

type Presenter = 'B1' | 'B2' | 'F0' | 'mesh';

it('s3 analytic visibility', async () => {
  wrapCounters();
  const adapter = (await navigator.gpu.requestAdapter())!;
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] as GPUFeatureName[] });
  const gpuErrors: string[] = [];
  device.addEventListener('uncapturederror', (e: any) => gpuErrors.push(String(e.error?.message ?? e)));
  let lost: string | undefined;
  void device.lost.then((info) => (lost = `${info.reason}: ${info.message}`));
  const results: Record<string, any> = {
    adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description },
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency,
    startedAt: new Date().toISOString(),
  };
  const save = () => writeJson(`results-${phases.join('+')}${env.tag ? `-${env.tag}` : ''}.json`, { ...results, gpuErrors, lost, counts });

  // ---------- shaders and pipelines ----------
  const fixtureSpecs = T.fixtureFaces();
  const baseTable = T.writeTable(fixtureSpecs, { build: 'fixture-default' });
  const texels = (words: Uint32Array) => {
    const rows = Math.ceil(words.length / 2048);
    const bytes = new Uint8Array(rows * 2048 * 4);
    bytes.set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength));
    return { bytes, rows };
  };
  const f0Program = (table: T.Table) => {
    const { bytes, rows } = texels(table.words);
    return createFieldProgram({
      code: S.f0ModuleCode,
      entries: { field: 'm_field', material: 'm_material' },
      uniforms: [],
      bounds: { min: table.bounds.min, max: table.bounds.max },
      part: { id: 'p0', name: 'fixture' },
      textures: [{ name: 'table', dimension: '2d', format: 'rgba8unorm', size: [2048, rows, 1], filter: 'nearest', address: 'clamp', texels: bytes }],
    } as any);
  };
  const program0 = f0Program(baseTable);
  const trace = createFieldTraceSource(program0);
  const f0Source = S.f0HostSource(trace.glue, trace.entry, maxSectionPieces);
  const sources: Record<Presenter, string> = { B1: S.b1Source, B2: S.b2Source, F0: f0Source, mesh: S.meshSource };
  for (const [name, code] of Object.entries(sources)) await commands.writeFile(`${outDir}/wgsl/${name}.wgsl`, code);
  await commands.writeFile(`${outDir}/wgsl/F0-module-code.wgsl`, S.f0ModuleCode);
  await commands.writeFile(`${outDir}/fixture-default.table.bin`, btoa(String.fromCharCode(...baseTable.container)), { encoding: 'base64' });
  await writeJson('fixture-default.header.json', baseTable.header);
  results.fixture = {
    faces: baseTable.faceCount,
    nodes: baseTable.nodeCount,
    edges: baseTable.edgeCount,
    edgeSegments: baseTable.edgeSegments,
    words: baseTable.words.length,
    containerBytes: baseTable.container.length,
    sections: baseTable.sections,
    kinds: fixtureSpecs.reduce<Record<string, number>>((a, f) => ((a[f.kind] = (a[f.kind] ?? 0) + 1), a), {}),
    f0ModuleHash: program0.module.hash,
    f0ModuleBytes: new TextEncoder().encode(S.f0ModuleCode).length,
  };

  const colorFormats: GPUColorTargetState[] = [{ format: 'rgba32float' }, { format: 'rgba32float' }];
  const compile: Record<string, any> = {};
  const pipelines: Partial<Record<Presenter, GPURenderPipeline>> = {};
  for (const name of ['B1', 'B2', 'F0', 'mesh'] as Presenter[]) {
    const before = { ...counts };
    const t0 = performance.now();
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ code: sources[name], label: `s3-${name}` });
    const info = await module.getCompilationInfo();
    const t1 = performance.now();
    const pipeline = await device.createRenderPipelineAsync({
      label: `s3-${name}`,
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs',
        buffers:
          name === 'mesh'
            ? [{ arrayStride: 28, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }, { shaderLocation: 2, offset: 24, format: 'float32' }] }]
            : [],
      },
      fragment: { module, entryPoint: 'fs', targets: colorFormats },
      primitive: { topology: 'triangle-list', cullMode: name === 'mesh' ? 'none' : 'front' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    const error = await device.popErrorScope();
    const t2 = performance.now();
    pipelines[name] = pipeline;
    compile[name] = {
      moduleMs: t1 - t0,
      pipelineMs: t2 - t1,
      totalMs: t2 - t0,
      sourceBytes: new TextEncoder().encode(sources[name]).length,
      messages: info.messages.map((m) => `${m.type} ${m.lineNum}:${m.linePos} ${m.message}`),
      error: error ? String(error.message) : null,
      modulesCreated: counts.modules - before.modules,
      pipelinesCreated: counts.renderPipelines - before.renderPipelines,
    };
  }
  results.compile = compile;
  await save();
  await note(`compiled ${JSON.stringify(compile, (k, v) => (k === 'messages' ? v.length : v))}`);
  expect(Object.values(compile).every((c: any) => c.error === null)).toBe(true);

  // ---------- resources ----------
  const uniform = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
  let capacityRows = 0;
  let u32Tex: GPUTexture | undefined;
  let rgbaTex: GPUTexture | undefined;
  const bind: Partial<Record<Presenter, GPUBindGroup>> = {};
  const rebind = () => {
    bind.B1 = device.createBindGroup({ layout: pipelines.B1!.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: u32Tex!.createView() }] });
    bind.B2 = device.createBindGroup({ layout: pipelines.B2!.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: u32Tex!.createView() }] });
    bind.F0 = device.createBindGroup({ layout: pipelines.F0!.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: rgbaTex!.createView() }, { binding: 2, resource: sampler }] });
    bind.mesh = device.createBindGroup({ layout: pipelines.mesh!.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });
  };
  /** Upload a table: a sub-range write into the existing textures when it fits, else new textures (never a pipeline). */
  const upload = (table: T.Table) => {
    const { bytes, rows } = texels(table.words);
    let reallocated = false;
    if (rows > capacityRows) {
      capacityRows = Math.max(16, 1 << Math.ceil(Math.log2(rows)));
      u32Tex?.destroy();
      rgbaTex?.destroy();
      u32Tex = device.createTexture({ size: [2048, capacityRows], format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      rgbaTex = device.createTexture({ size: [2048, capacityRows], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      rebind();
      reallocated = true;
    }
    device.queue.writeTexture({ texture: u32Tex! }, bytes, { bytesPerRow: 8192 }, { width: 2048, height: rows });
    device.queue.writeTexture({ texture: rgbaTex! }, bytes, { bytesPerRow: 8192 }, { width: 2048, height: rows });
    return { rows, bytes: bytes.length, reallocated };
  };
  let meshBuffer: GPUBuffer | undefined;
  let meshVertices = 0;
  let meshInstances = 1;
  const uploadMesh = (vertices: Float32Array, instances: number) => {
    meshBuffer?.destroy();
    meshBuffer = device.createBuffer({ size: Math.max(28, vertices.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(meshBuffer, 0, vertices);
    meshVertices = vertices.length / 7;
    meshInstances = instances;
  };
  let faceCount = 0;
  const setCamera = (cam: T.Camera, table: T.Table, k = 1) => {
    const u = new Float32Array(28);
    u.set([...cam.eye, 0, ...cam.fwd, 0, ...cam.right, 0, ...cam.up, 0, cam.width, cam.height, cam.near, cam.far, ...table.bounds.min, k, ...table.bounds.max, 26], 0);
    device.queue.writeBuffer(uniform, 0, u);
    faceCount = table.faceCount;
  };

  const targets = new Map<string, { a: GPUTexture; n: GPUTexture; d: GPUTexture; w: number; h: number }>();
  const target = (w: number, h: number) => {
    const key = `${w}x${h}`;
    if (!targets.has(key)) {
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
      targets.set(key, {
        a: device.createTexture({ size: [w, h], format: 'rgba32float', usage }),
        n: device.createTexture({ size: [w, h], format: 'rgba32float', usage }),
        d: device.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }),
        w,
        h,
      });
    }
    return targets.get(key)!;
  };
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const queryResolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const queryRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  /** One frame of a presenter: wall time from encode to queue completion, and the pass's timestamp interval. */
  const frame = async (p: Presenter, w: number, h: number, readback = false) => {
    const tg = target(w, h);
    const t0 = performance.now();
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: tg.a.createView(), clearValue: { r: -1, g: -1, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: tg.n.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: tg.d.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
    });
    pass.setPipeline(pipelines[p]!);
    pass.setBindGroup(0, bind[p]!);
    if (p === 'mesh') {
      pass.setVertexBuffer(0, meshBuffer!);
      pass.draw(meshVertices, meshInstances);
    } else {
      pass.draw(36, p === 'B2' ? faceCount : 1);
    }
    pass.end();
    enc.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
    enc.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
    let bufA: GPUBuffer | undefined;
    let bufN: GPUBuffer | undefined;
    if (readback) {
      bufA = device.createBuffer({ size: w * h * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      bufN = device.createBuffer({ size: w * h * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      enc.copyTextureToBuffer({ texture: tg.a }, { buffer: bufA, bytesPerRow: w * 16 }, [w, h]);
      enc.copyTextureToBuffer({ texture: tg.n }, { buffer: bufN, bytesPerRow: w * 16 }, [w, h]);
    }
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    const wallMs = performance.now() - t0;
    await queryRead.mapAsync(GPUMapMode.READ);
    const ts = new BigUint64Array(queryRead.getMappedRange().slice(0));
    queryRead.unmap();
    const gpuMs = Number(ts[1]! - ts[0]!) / 1e6;
    let a: Float32Array | undefined;
    let n: Float32Array | undefined;
    if (readback) {
      await bufA!.mapAsync(GPUMapMode.READ);
      a = new Float32Array(bufA!.getMappedRange().slice(0));
      bufA!.destroy();
      await bufN!.mapAsync(GPUMapMode.READ);
      n = new Float32Array(bufN!.getMappedRange().slice(0));
      bufN!.destroy();
    }
    return { wallMs, gpuMs, a, n };
  };

  // ---------- comparison against the CPU reference ----------
  const edgeMask = (id: ArrayLike<number>, w: number, h: number) => {
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if ((x + 1 < w && id[k] !== id[k + 1]) || (y + 1 < h && id[k] !== id[k + w])) m[k] = 1;
    }
    return m;
  };
  const near = (m: Uint8Array, w: number, h: number, x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && m[yy * w + xx]) return true;
    }
    return false;
  };
  const agreement = (ma: Uint8Array, mb: Uint8Array, w: number, h: number) => {
    let na = 0, hitA = 0, nb = 0, hitB = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (ma[k]) { na++; if (near(mb, w, h, x, y)) hitA++; }
      if (mb[k]) { nb++; if (near(ma, w, h, x, y)) hitB++; }
    }
    return { refEdgePixels: na, recall: na ? hitA / na : 1, testEdgePixels: nb, precision: nb ? hitB / nb : 1 };
  };
  const ids = (a: Float32Array) => {
    const out = new Int32Array(a.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = a[i * 4]! < 0 ? -1 : Math.round(a[i * 4 + 1]!);
    return out;
  };
  const compare = (a: Float32Array, n: Float32Array, ref: T.Frame) => {
    const { width: w, height: h } = ref;
    const gid = ids(a);
    const refEdges = edgeMask(ref.id, w, h);
    let interior = 0, wrongInterior = 0, missingInterior = 0, extraInterior = 0, wrongAll = 0, compared = 0, over = 0, normalsOver = 0;
    const dErr: number[] = [];
    const nErr: number[] = [];
    let work0 = 0, work1 = 0, hits = 0;
    for (let k = 0; k < w * h; k++) if (gid[k] !== -1) { hits++; work0 += a[k * 4 + 2]!; work1 += a[k * 4 + 3]!; }
    const err = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (gid[k] !== ref.id[k]) wrongAll++;
      if (near(refEdges, w, h, x, y)) continue;
      interior++;
      if (gid[k] !== ref.id[k]) {
        wrongInterior++;
        if (gid[k] === -1) missingInterior++;
        else if (ref.id[k] === -1) extraInterior++;
        err[k] = 2;
        continue;
      }
      if (ref.id[k] === -1) continue;
      compared++;
      const de = Math.abs(a[k * 4]! - ref.t[k]!);
      dErr.push(de);
      if (de > 0.05) { over++; err[k] = 1; }
      const c = Math.max(-1, Math.min(1, n[k * 4]! * ref.n[k * 3]! + n[k * 4 + 1]! * ref.n[k * 3 + 1]! + n[k * 4 + 2]! * ref.n[k * 3 + 2]!));
      const ang = (Math.acos(c) * 180) / Math.PI;
      nErr.push(ang);
      if (ang > 2) normalsOver++;
    }
    return {
      metrics: {
        pixels: w * h,
        interiorPixels: interior,
        comparedHitPixels: compared,
        wrongFaceInterior: wrongInterior,
        missingInterior,
        extraInterior,
        idMismatchAllPixels: wrongAll,
        depthMaxMm: dErr.length ? maxOf(dErr) : 0,
        depthP99Mm: quantile(dErr, 0.99),
        depthMedianMm: median(dErr),
        depthOver005: over,
        normalMaxDeg: nErr.length ? maxOf(nErr) : 0,
        normalP99Deg: quantile(nErr, 0.99),
        normalsOver2Deg: normalsOver,
        edgesVsCpu: agreement(refEdges, edgeMask(gid, w, h), w, h),
        hitPixels: hits,
        meanWork0: hits ? work0 / hits : 0,
        meanWork1: hits ? work1 / hits : 0,
      },
      err,
      gid,
    };
  };

  // ---------- pictures ----------
  const colorOf = (specs: T.FaceSpec[], ordinal: number) => T.palette[specs[ordinal % specs.length]?.color ?? 0] ?? [0.5, 0.5, 0.5];
  const png = async (name: string, w: number, h: number, rgba: Uint8ClampedArray) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.putImageData(new ImageData(rgba as any, w, h), 0, 0);
    await commands.writeFile(`${outDir}/png/${name}.png`, canvas.toDataURL('image/png').split(',')[1]!, { encoding: 'base64' });
  };
  const shade = (id: ArrayLike<number>, nrm: ArrayLike<number>, stride: number, w: number, h: number, specs: T.FaceSpec[]) => {
    const out = new Uint8ClampedArray(w * h * 4);
    const L = [0.35, -0.55, 0.76];
    const edges = edgeMask(id, w, h);
    for (let k = 0; k < w * h; k++) {
      if (id[k]! < 0) { out.set([235, 237, 240, 255], k * 4); continue; }
      const c = colorOf(specs, id[k]!);
      const ndl = Math.max(0, nrm[k * stride]! * L[0]! + nrm[k * stride + 1]! * L[1]! + nrm[k * stride + 2]! * L[2]!);
      const s = (0.3 + 0.7 * ndl) * (edges[k] ? 0.45 : 1);
      out.set([c[0] * s * 255, c[1] * s * 255, c[2] * s * 255, 255], k * 4);
    }
    return out;
  };
  const errPicture = (err: Uint8Array, ref: T.Frame) => {
    const out = new Uint8ClampedArray(err.length * 4);
    for (let k = 0; k < err.length; k++) {
      const base = ref.id[k]! >= 0 ? 200 : 255;
      out.set(err[k] === 2 ? [230, 20, 20, 255] : err[k] === 1 ? [255, 160, 0, 255] : [base, base, base, 255], k * 4);
    }
    return out;
  };

  // ---------- correctness on the base fixture at two resolutions ----------
  const resolutions: Array<[number, number]> = [
    [512, 384],
    [1024, 768],
  ];
  upload(baseTable);
  const fine = T.gridMesh(fixtureSpecs, 0.35, (2 * Math.PI) / 256);
  uploadMesh(fine.vertices, 1);
  results.meshFine = { triangles: fine.triangles, bytes: fine.vertices.byteLength, cellMm: 0.35, angleRad: (2 * Math.PI) / 256 };
  const correctness: Record<string, any> = {};
  if (phases.includes('correct')) {
    const views: Array<[string, number, number]> = [['overview', 512, 384], ['grazing', 512, 384], ['overview', 1024, 768]];
    for (const [view, w, h] of views) {
      const cam = view === 'grazing' ? T.lookAt([-75, -52, 5], [2, 0, 3], (30 * Math.PI) / 180, w, h) : T.fitCamera(baseTable.bounds, w, h);
      setCamera(cam, baseTable);
      const tr = performance.now();
      const ref = T.cpuReference(baseTable.words, cam);
      const refMs = performance.now() - tr;
      const key = `${view}-${w}x${h}`;
      correctness[key] = { cpuReferenceMs: refMs };
      if (w === 512) await png(`cpu-reference-${key}`, w, h, shade(ref.id, ref.n, 3, w, h, fixtureSpecs));
      const meshFrame = await frame('mesh', w, h, true);
      const meshIds = ids(meshFrame.a!);
      for (const p of (['B1', 'B2', 'F0', 'mesh'] as Presenter[]).filter((q) => !(env.skipF0 && q === 'F0'))) {
        const f = p === 'mesh' ? meshFrame : await frame(p, w, h, true);
        const c = compare(f.a!, f.n!, ref);
        correctness[key][p] = { ...c.metrics, edgesVsMesh: agreement(edgeMask(meshIds, w, h), edgeMask(c.gid, w, h), w, h), frameMs: f.wallMs };
        if (w === 512) {
          await png(`${p}-shaded-${key}`, w, h, shade(c.gid, f.n!, 4, w, h, fixtureSpecs));
          await png(`${p}-errors-${key}`, w, h, errPicture(c.err, ref));
        }
        await note(`correct ${key} ${p} ${JSON.stringify(correctness[key][p])}`);
      }
      results.correctness = correctness;
      await save();
    }
  }

  // ---------- frame time, interleaved, two resolutions ----------
  if (phases.includes('timing')) {
    const timing: Record<string, any> = {};
    for (const [w, h] of resolutions) {
      const cam = T.fitCamera(baseTable.bounds, w, h);
      setCamera(cam, baseTable);
      const order: Presenter[] = (['B1', 'B2', 'F0', 'mesh'] as Presenter[]).filter((q) => !(env.skipF0 && q === 'F0'));
      const samples: Record<string, { wall: number[]; gpu: number[]; warm?: number }> = {};
      for (const p of order) { samples[p] = { wall: [], gpu: [] }; samples[p]!.warm = (await frame(p, w, h)).wallMs; }
      const rounds = Number(env.rounds ?? 9);
      const f0Rounds = w > 512 ? 1 : Number(env.f0Rounds ?? 3);
      for (let r = 0; r < rounds; r++) {
        for (const p of r % 2 ? [...order].reverse() : order) {
          if (p === 'F0' && r >= f0Rounds) continue;
          const f = await frame(p, w, h);
          samples[p]!.wall.push(f.wallMs);
          samples[p]!.gpu.push(f.gpuMs);
        }
      }
      timing[`${w}x${h}`] = Object.fromEntries(Object.entries(samples).map(([p, s]) => [p, { wallMedianMs: median(s.wall), wallMinMs: Math.min(...s.wall), wallMaxMs: Math.max(...s.wall), gpuMedianMs: median(s.gpu), samples: s.wall.length, wall: s.wall, warmMs: s.warm }]));
      await note(`timing ${w}x${h} ${JSON.stringify(Object.fromEntries(Object.entries(timing[`${w}x${h}`]).map(([p, v]: any) => [p, v.wallMedianMs])))}`);
      results.timing = timing;
      await save();
    }
  }

  // ---------- face-count ladder ----------
  if (phases.includes('growth')) {
    const growth: any[] = [];
    const w = 512, h = 384;
    const ks: number[] = String(env.ks ?? '1,2,4,8,12').split(',').map(Number);
    const standard = T.gridMesh(fixtureSpecs, 1.0, (2 * Math.PI) / 64);
    let f0Skip = false;
    for (const k of ks) {
      const specs = T.gridFaces(k);
      const tb = performance.now();
      const table = T.writeTable(specs, { build: `grid-${k}` });
      const buildMs = performance.now() - tb;
      const row: any = { k, faces: table.faceCount, nodes: table.nodeCount, edges: table.edgeCount, edgeSegments: table.edgeSegments, tableBytes: table.words.byteLength, buildMs, meshTriangles: standard.triangles * k * k };
      const up = upload(table);
      row.upload = up;
      uploadMesh(standard.vertices, k * k);
      const cam = T.fitCamera(table.bounds, w, h);
      setCamera(cam, table, k);
      try {
        const t0 = performance.now();
        f0Program(table);
        row.f0EnvelopeMs = performance.now() - t0;
        row.f0Contract = 'ok';
      } catch (error) {
        row.f0Contract = String((error as Error).message).slice(0, 300);
      }
      const tr = performance.now();
      const ref = T.cpuReference(table.words, cam);
      row.cpuReferenceMs = performance.now() - tr;
      const presenters: Presenter[] = ['B1', 'B2', 'mesh', ...(f0Skip ? [] : (['F0'] as Presenter[]))];
      for (const p of presenters) {
        const f = await frame(p, w, h, true);
        const c = compare(f.a!, f.n!, ref);
        row[p] = { firstFrameMs: f.wallMs, wrongFaceInterior: c.metrics.wrongFaceInterior, missingInterior: c.metrics.missingInterior, depthMaxMm: c.metrics.depthMaxMm, depthOver005: c.metrics.depthOver005, normalsOver2Deg: c.metrics.normalsOver2Deg };
        if (k === 4) await png(`${p}-grid-k4`, w, h, shade(c.gid, f.n!, 4, w, h, specs));
      }
      const rounds = Number(env.growthRounds ?? 5);
      for (const p of presenters) row[p].wall = [];
      for (let r = 0; r < rounds; r++) {
        for (const p of presenters) {
          if (p === 'F0' && (r >= 1 || row.F0.firstFrameMs > 60_000)) continue;
          const f = await frame(p, w, h);
          row[p].wall.push(f.wallMs);
          row[p].gpu = [...(row[p].gpu ?? []), f.gpuMs];
        }
      }
      for (const p of presenters) { row[p].wallMedianMs = median(row[p].wall); row[p].gpuMedianMs = median(row[p].gpu ?? []); }
      if (!f0Skip && row.F0 && row.F0.firstFrameMs > 60_000) f0Skip = true;
      growth.push(row);
      results.growth = growth;
      await save();
      await note(`growth k=${k} faces=${row.faces} ${presenters.map((p) => `${p}=${row[p].wallMedianMs?.toFixed(1)}ms`).join(' ')}`);
    }
  }

  // ---------- many trim loops on one face (perforated plate) ----------
  if (phases.includes('loops')) {
    const w = 512, h = 384;
    const rows: any[] = [];
    for (const n of String(env.ns ?? '2,4,8,16,24').split(',').map(Number)) {
      const specs = T.perforatedPlate(n);
      const table = T.writeTable(specs, { build: `perforated-${n}` });
      upload(table);
      const cam = T.lookAt([-120, -260, 230], [0, 0, -2], (30 * Math.PI) / 180, w, h);
      setCamera(cam, table);
      const ref = T.cpuReference(table.words, cam);
      const row: any = { n, loopsOnTopFace: n * n + 1, faces: table.faceCount, tableBytes: table.words.byteLength };
      for (const p of ['B1', 'B2'] as Presenter[]) {
        const f = await frame(p, w, h, true);
        const c = compare(f.a!, f.n!, ref);
        row[p] = { firstFrameMs: f.wallMs, wrongFaceInterior: c.metrics.wrongFaceInterior, depthOver005: c.metrics.depthOver005, wall: [] as number[] };
        if (n === 16) await png(`${p}-perforated-16`, w, h, shade(c.gid, f.n!, 4, w, h, specs));
      }
      for (let r = 0; r < 5; r++) for (const p of ['B1', 'B2'] as Presenter[]) row[p].wall.push((await frame(p, w, h)).wallMs);
      for (const p of ['B1', 'B2']) row[p].wallMedianMs = median(row[p].wall);
      rows.push(row);
      results.loops = rows;
      await save();
      await note(`loops n=${n} B1=${row.B1.wallMedianMs} B2=${row.B2.wallMedianMs} wrong=${row.B1.wrongFaceInterior}/${row.B2.wrongFaceInterior}`);
    }
  }

  // ---------- 100 table swaps with topology changes ----------
  if (phases.includes('swaps')) {
    const w = 256, h = 192;
    upload(baseTable);
    const cam = T.fitCamera(baseTable.bounds, w, h);
    const before = { ...counts };
    const edits: any[] = [];
    let previous = baseTable;
    let lastSpecs = fixtureSpecs;
    let lastTable = baseTable;
    const hashes = new Set<string>();
    const edits100 = Number(env.edits ?? 100);
    for (let e = 0; e < edits100; e++) {
      const params: T.PlateParams = { holeRadius: 3 + (e % 10) * 0.2, extraHole: e % 10 === 9, bossRadius: 10 + (e % 7) * 0.25 };
      const specs = T.fixtureFaces(params);
      const t0 = performance.now();
      const table = T.writeTable(specs, { build: `edit-${e}` });
      const t1 = performance.now();
      // which face records changed, by content hash per ordinal
      const hashOf = (tb: T.Table) => {
        const m = new Map<number, string>();
        for (let i = 0; i < tb.faceCount; i++) { const b = tb.sections.faces.offset + i * 16; m.set(tb.words[b + 5]!, `${tb.words[b + 11]}:${tb.words[b + 12]}`); }
        return m;
      };
      const ha = hashOf(previous);
      const hb = hashOf(table);
      let changedFaces = 0;
      for (const [ord, hash] of hb) if (ha.get(ord) !== hash) changedFaces++;
      const sameLayout = previous.words.length === table.words.length && previous.faceCount === table.faceCount && JSON.stringify(previous.sections) === JSON.stringify(table.sections);
      let changedWords = 0;
      if (sameLayout) for (let i = 0; i < table.words.length; i++) if (previous.words[i] !== table.words[i]) changedWords++;
      const up = upload(table);
      setCamera(cam, table);
      const t2 = performance.now();
      const program = f0Program(table);
      const t3 = performance.now();
      const envelopeChars = JSON.stringify(program).length;
      const t4 = performance.now();
      hashes.add(program.module.hash);
      const tm = performance.now();
      const mesh = T.gridMesh(specs, 1.0, (2 * Math.PI) / 64);
      const meshMs = performance.now() - tm;
      const frames: Record<string, number> = {};
      for (const p of ['B1', 'B2'] as Presenter[]) frames[p] = (await frame(p, w, h)).wallMs;
      setCamera(T.fitCamera(baseTable.bounds, 128, 96), table);
      frames.F0_128x96 = (await frame('F0', 128, 96)).wallMs;
      setCamera(cam, table);
      edits.push({ e, params, faces: table.faceCount, topologyChange: !sameLayout, changedFaces, changedWords, totalWords: table.words.length, tableMs: t1 - t0, upload: up, f0EnvelopeMs: t3 - t2, f0StringifyMs: t4 - t3, f0EnvelopeChars: envelopeChars, meshRebuildMs: meshMs, meshBytes: mesh.vertices.byteLength, frames });
      previous = table;
      lastSpecs = specs;
      lastTable = table;
    }
    const delta = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v - (before as any)[k]]));
    const ref = T.cpuReference(lastTable.words, cam);
    const final: Record<string, any> = {};
    for (const p of ['B1', 'B2', 'F0'] as Presenter[]) {
      setCamera(cam, lastTable);
      const f = await frame(p, w, h, true);
      final[p] = compare(f.a!, f.n!, ref).metrics;
    }
    results.swaps = { edits: edits.length, countersDelta: delta, f0ModuleHashes: [...hashes], final, perEdit: edits };
    void lastSpecs;
    await save();
    await note(`swaps ${JSON.stringify(delta)} hashes=${hashes.size}`);
    expect(delta.modules).toBe(0);
    expect(delta.renderPipelines).toBe(0);
  }
  results.finishedAt = new Date().toISOString();
  await save();
});
