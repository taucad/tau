/* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- the WebGPU device and Three's TSL nodes are untyped here. */
/**
 * The BRep table presenter's binding test (BRep WGSL blueprint, work package W40, first step; gate G2 rulings 1 and 20).
 * Groundwork, not the presenter: it decides how the presenter's static WGSL reads the face table's word block inside a
 * TSL node material drawn in the scene pass, by measuring the two candidates on the same payload.
 *
 * - `storage`: one `storage()` node over a `StorageBufferAttribute`, given a fixed binding name and listed as an include
 *   of the code node whose WGSL reads it (`tau_brep_words.value[i]`).
 * - `texture`: one `r32uint` `DataTexture` 2048 words wide, read with `textureLoad`, handed to the `wgslFn` entry as a
 *   `texture_2d<u32>` parameter, as the field presenter hands its textures to its glue.
 *
 * Each runs a table of 96 Ki words (384 KiB) and one of 4 Mi words (16 MiB). The static body is the same text for both:
 * a probe word for each pixel and a 32-word face-record walk read as floats, the shape of S6's `face()`. Every pixel
 * writes its probe word's four bytes, so a read-back is the word block itself.
 *
 * Counts come from the device, wrapped before Three sees it: shader modules, render and compute pipelines, bind groups,
 * buffers and textures created, and bytes written with `writeBuffer` and `writeTexture`, split by whether they reach
 * the table's own GPU resource. No row reads a clock. Invariant I2: no data change creates a shader module or pipeline.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { commands } from 'vitest/browser';
import {
  DataTexture,
  Mesh,
  NearestFilter,
  NoBlending,
  NoColorSpace,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  RedIntegerFormat,
  RenderTarget,
  Scene,
  UnsignedByteType,
  UnsignedIntType,
} from 'three';
import { MeshBasicNodeMaterial, StorageBufferAttribute, UniformNode, WebGPURenderer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { screenCoordinate, storage, texture, wgsl, wgslFn } from 'three/tsl';

declare module 'vitest' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Vitest's ProvidedContext is augmented through interface merging.
  interface ProvidedContext {
    /** Whether the rows write their counts and generated WGSL (brep-presenter-binding.vitest.browser.config.ts). */
    brepBindingEvidence: boolean;
  }
}

type WebGpuRendererParameters = NonNullable<ConstructorParameters<typeof WebGPURenderer>[0]>;

/** The render target: 64 × 64 pixels, one probe word each. An RGBA8 row of 64 texels is 256 bytes. */
const size = 64;
const pixels = size * size;
/** Width in words of the data texture, as S3's `B2.wgsl` (`i & 2047u`, `i >> 11u`). */
const textureWidth = 2048;
/** Words of the face-record region at the start of the block: float bits, so the walk never reads a NaN. */
const recordWords = 256;
/** A sub-range write: this many words changed, as a parameter step changes a few hundred table words. */
const stepWords = 300;

/** The two candidate bindings. */
type Binding = 'storage' | 'texture';

/** One table size under test. */
type TableCase = Readonly<{ name: 'face-table-384k' | 'face-table-16m'; words: number }>;

const tableCases: readonly TableCase[] = [
  { name: 'face-table-384k', words: 96 * 1024 },
  { name: 'face-table-16m', words: 4 * 1024 * 1024 },
];

/** What the wrapped device counted. Every field is a running total. */
type DeviceCounts = {
  shaderModules: number;
  renderPipelines: number;
  computePipelines: number;
  bindGroups: number;
  /** Buffers created, read-back staging buffers (`MAP_READ`) apart. */
  buffers: number;
  readbackBuffers: number;
  textures: number;
  /**
   * Uploads and bytes that reach the table's GPU buffer or texture: `writeBuffer`, `writeTexture`, and a buffer created
   * `mappedAtCreation` (how Three fills a new storage buffer).
   */
  tableWrites: number;
  tableBytes: number;
  /** The same for every other resource (Three's uniform blocks, the draw's own buffers). */
  otherWrites: number;
  otherBytes: number;
};

/** The device as the rows read it: counts, created module sources and the compiler's messages. */
type InstrumentedDevice = Readonly<{
  device: any;
  counts: DeviceCounts;
  modules: Array<{ code: string; module: any }>;
  errors: string[];
  /** The GPU resources whose writes count as table writes. */
  tableResources: Set<unknown>;
  /**
   * Uploads since the last step, as (GPU resource, bytes): `writeBuffer`, `writeTexture` and buffers created mapped.
   * A step attributes them once the table's resource is known, since Three creates it during the frame.
   */
  uploads: Array<[unknown, number]>;
}>;

/** Bytes a `writeBuffer` call moves: `dataOffset` and `size` count elements for a typed array, bytes otherwise. */
const bufferWriteBytes = (data: ArrayBufferView | ArrayBuffer, dataOffset = 0, sizeArgument?: number): number => {
  const element = ArrayBuffer.isView(data)
    ? ((data as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1)
    : 1;
  const length = ArrayBuffer.isView(data) ? data.byteLength / element : data.byteLength;
  return (sizeArgument ?? length - dataOffset) * element;
};

/** Bytes a `writeTexture` call moves: rows times the row pitch, or the data's length for a single row. */
const textureWriteBytes = (
  data: ArrayBufferView | ArrayBuffer,
  layout: Readonly<{ offset?: number; bytesPerRow?: number }>,
  extent: Readonly<{ width?: number; height?: number; depthOrArrayLayers?: number }> | readonly number[],
): number => {
  const [height, layers] = Array.isArray(extent)
    ? [extent[1] ?? 1, extent[2] ?? 1]
    : [
        (extent as { height?: number }).height ?? 1,
        (extent as { depthOrArrayLayers?: number }).depthOrArrayLayers ?? 1,
      ];
  return layout.bytesPerRow === undefined
    ? data.byteLength - (layout.offset ?? 0)
    : layout.bytesPerRow * height * layers;
};

/** Request a device and wrap the methods whose calls the rows count, before Three is handed it. */
const createInstrumentedDevice = async (): Promise<InstrumentedDevice> => {
  // `lib.dom` here predates the WebGPU types: the adapter and device are read through the parts these rows use.
  const { gpu } = navigator as Navigator & { readonly gpu: { requestAdapter: () => Promise<any> } };
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error('The binding rows need a WebGPU adapter.');
  }
  const device = await adapter.requestDevice();
  const counts: DeviceCounts = {
    shaderModules: 0,
    renderPipelines: 0,
    computePipelines: 0,
    bindGroups: 0,
    buffers: 0,
    readbackBuffers: 0,
    textures: 0,
    tableWrites: 0,
    tableBytes: 0,
    otherWrites: 0,
    otherBytes: 0,
  };
  const uploads: Array<[unknown, number]> = [];
  const modules: Array<{ code: string; module: any }> = [];
  const errors: string[] = [];
  const tableResources = new Set<unknown>();
  device.addEventListener('uncapturederror', (event: any) => errors.push(String(event.error.message)));

  const wrap = (owner: any, method: string, count: (...parameters: any[]) => void): void => {
    const original = owner[method] as ((...parameters: any[]) => any) | undefined;
    if (typeof original !== 'function') {
      return;
    }
    owner[method] = (...parameters: any[]): any => {
      count(...parameters);
      return original.apply(owner, parameters);
    };
  };
  const originalModule = device.createShaderModule.bind(device);
  device.createShaderModule = (descriptor: { code: string }): any => {
    counts.shaderModules += 1;
    const module = originalModule(descriptor);
    modules.push({ code: descriptor.code, module });
    return module;
  };
  wrap(device, 'createRenderPipeline', () => {
    counts.renderPipelines += 1;
  });
  wrap(device, 'createRenderPipelineAsync', () => {
    counts.renderPipelines += 1;
  });
  wrap(device, 'createComputePipeline', () => {
    counts.computePipelines += 1;
  });
  wrap(device, 'createComputePipelineAsync', () => {
    counts.computePipelines += 1;
  });
  wrap(device, 'createBindGroup', () => {
    counts.bindGroups += 1;
  });
  const originalBuffer = device.createBuffer.bind(device);
  device.createBuffer = (descriptor: { size: number; usage: number; mappedAtCreation?: boolean }): any => {
    // GPUBufferUsage.MAP_READ (bit 0): a read-back staging buffer, one per `readRenderTargetPixelsAsync`.
    if (descriptor.usage % 2 === 0) {
      counts.buffers += 1;
    } else {
      counts.readbackBuffers += 1;
    }
    const buffer = originalBuffer(descriptor);
    if (descriptor.mappedAtCreation) {
      uploads.push([buffer, descriptor.size]);
    }
    return buffer;
  };
  wrap(device, 'createTexture', () => {
    counts.textures += 1;
  });
  // `writeBuffer(buffer, offset, data, dataOffset?, size?)` and `writeTexture(destination, data, layout, extent)`.
  wrap(device.queue, 'writeBuffer', (...parameters: any[]) => {
    const [buffer, , data, dataOffset, sizeArgument] = parameters;
    uploads.push([buffer, bufferWriteBytes(data, dataOffset, sizeArgument)]);
  });
  wrap(device.queue, 'writeTexture', (...parameters: any[]) => {
    const [destination, data, layout, extent] = parameters;
    uploads.push([destination.texture, textureWriteBytes(data, layout, extent)]);
  });
  return { device, counts, modules, errors, tableResources, uploads };
};

/** The difference of two count snapshots. */
const countsSince = (before: DeviceCounts, after: DeviceCounts): DeviceCounts =>
  Object.fromEntries(
    Object.entries(after).map(([key, value]) => [key, value - before[key as keyof DeviceCounts]]),
  ) as DeviceCounts;

/**
 * The static body both bindings share. `words` is how a function reaches the block: nothing for the storage binding
 * (a module-scope variable), a `texture_2d<u32>` parameter threaded through every function for the texture binding.
 */
const createProbeSource = (binding: Binding): Readonly<{ accessor: string; probe: string }> => {
  const parameter = binding === 'texture' ? ', words: texture_2d<u32>' : '';
  const argument = binding === 'texture' ? 'words, ' : '';
  const accessor =
    binding === 'texture'
      ? `fn tau_brep_word(words: texture_2d<u32>, i: u32) -> u32 {
  return textureLoad(words, vec2u(i & ${textureWidth - 1}u, i >> ${Math.log2(textureWidth)}u), 0).x;
}`
      : `fn tau_brep_word(i: u32) -> u32 {
  return tau_brep_words.value[i];
}`;
  // One face record of 32 words read as floats (S6's \`face()\`), then the pixel's probe word as four bytes.
  const probe = `fn tau_brep_probe(frag: vec2f, base: u32, record: u32${parameter}) -> vec4f {
  let pixel = vec2u(frag);
  let index = pixel.y * ${size}u + pixel.x;
  var word = tau_brep_word(${argument}base + index);
  var sum = 0.0;
  let first = record + (index % 8u) * 32u;
  for (var k = 0u; k < 32u; k++) {
    sum += bitcast<f32>(tau_brep_word(${argument}first + k));
  }
  if (sum != sum) {
    word = 0u;
  }
  return vec4f(
    f32(word & 255u),
    f32((word >> 8u) & 255u),
    f32((word >> 16u) & 255u),
    f32(word >> 24u),
  ) / 255.0;
}`;
  return { accessor, probe };
};

/**
 * A deterministic word block: float bits in the record region, then a linear congruential step of the index and `seed`
 * (every word distinct within a block, and different between seeds).
 */
const createWords = (count: number, seed: number): Uint32Array<ArrayBuffer> => {
  const words = new Uint32Array(count);
  const floats = new Float32Array(words.buffer, 0, recordWords);
  for (let index = 0; index < recordWords; index++) {
    floats[index] = (index % 17) * 0.25 - 2;
  }
  for (let index = recordWords; index < count; index++) {
    words[index] = (index * 69_069 + seed * 1_013_904_223) % 4_294_967_296;
  }
  return words;
};

/** The table on the GPU through one binding, and how to change it. */
type BoundTable = Readonly<{
  /** The node material in the scene pass. */
  material: MeshBasicNodeMaterial;
  /** Which word the first pixel probes: a uniform write. */
  base: UniformNode<'uint', number>;
  /** The words the host holds (the CPU copy a sub-range write edits). */
  words: () => Uint32Array<ArrayBuffer>;
  /** Write `values` at `start` through Three's API: an update range for the buffer, the whole texture otherwise. */
  writeRange: (start: number, values: Uint32Array) => void;
  /** Replace the table with another block (same size or grown): a new buffer attribute or texture on the same node. */
  replace: (next: Uint32Array<ArrayBuffer>) => void;
  /** The table's GPU resource now, once Three has created it. */
  gpuResource: (renderer: WebGPURenderer) => unknown;
  dispose: () => void;
}>;

const createWordTexture = (words: Uint32Array<ArrayBuffer>): DataTexture => {
  const created = new DataTexture(words, textureWidth, words.length / textureWidth, RedIntegerFormat, UnsignedIntType);
  created.magFilter = NearestFilter;
  created.minFilter = NearestFilter;
  created.generateMipmaps = false;
  created.flipY = false;
  created.colorSpace = NoColorSpace;
  created.needsUpdate = true;
  return created;
};

const createMaterial = (output: Node): MeshBasicNodeMaterial => {
  const material = new MeshBasicNodeMaterial({
    blending: NoBlending,
    transparent: false,
    toneMapped: false,
    fog: false,
  });
  material.lights = false;
  material.outputNode = output;
  return material;
};

const bindTable = (binding: Binding, initial: Uint32Array<ArrayBuffer>): BoundTable => {
  const source = createProbeSource(binding);
  const base = new UniformNode<'uint', number>(recordWords, 'uint');
  const record = new UniformNode<'uint', number>(0, 'uint');
  let words = initial;
  if (binding === 'storage') {
    let attribute = new StorageBufferAttribute(words, 1);
    const wordsNode = storage(attribute, 'uint', attribute.count).toReadOnly().setName('tau_brep_words');
    const accessor = wgsl(source.accessor, [wordsNode]);
    const probe = wgslFn(source.probe, [accessor]);
    const material = createMaterial(probe({ frag: screenCoordinate, base, record }) as unknown as Node);
    return {
      material,
      base,
      words: () => words,
      writeRange: (start, values) => {
        words.set(values, start);
        attribute.addUpdateRange(start, values.length);
        attribute.needsUpdate = true;
      },
      replace: (next) => {
        words = next;
        attribute = new StorageBufferAttribute(next, 1);
        wordsNode.value = attribute;
      },
      gpuResource: (renderer) => (renderer.backend as any).get(attribute).buffer,
      dispose: () => {
        material.dispose();
      },
    };
  }
  let dataTexture = createWordTexture(words);
  const wordsNode = texture(dataTexture);
  const accessor = wgsl(source.accessor);
  const probe = wgslFn(source.probe, [accessor]);
  const material = createMaterial(probe({ frag: screenCoordinate, base, record, words: wordsNode }) as unknown as Node);
  return {
    material,
    base,
    words: () => words,
    writeRange: (start, values) => {
      words.set(values, start);
      // Three's WebGPU backend reads no update ranges on a texture: a write re-uploads the whole texture.
      dataTexture.addUpdateRange(start, values.length);
      dataTexture.needsUpdate = true;
    },
    replace: (next) => {
      words = next;
      const previous = dataTexture;
      dataTexture = createWordTexture(next);
      wordsNode.value = dataTexture;
      previous.dispose();
    },
    gpuResource: (renderer) => (renderer.backend as any).get(dataTexture).texture,
    dispose: () => {
      material.dispose();
      dataTexture.dispose();
    },
  };
};

/** One row's record: what a step cost, in counts. */
type StepRecord = Readonly<{ step: string; counts: DeviceCounts; mismatches: number }>;

/** The rows' evidence, written when the config provides `brepBindingEvidence`. */
type CaseEvidence = {
  binding: Binding;
  table: TableCase['name'];
  words: number;
  limits: Record<string, number>;
  shader: { vertex: string; fragment: string };
  compilerMessages: Array<{ type: string; message: string; line: number }>;
  steps: StepRecord[];
};

const evidence: CaseEvidence[] = [];

describe.each(tableCases)('BRep presenter binding, $name', (tableCase) => {
  describe.each(['storage', 'texture'] as const)('through a %s binding', (binding) => {
    let instrumented: InstrumentedDevice;
    let renderer: WebGPURenderer;
    let scene: Scene;
    let camera: OrthographicCamera;
    let target: RenderTarget;
    let bound: BoundTable;
    let mesh: Mesh;
    const record: CaseEvidence = {
      binding,
      table: tableCase.name,
      words: tableCase.words,
      limits: {},
      shader: { vertex: '', fragment: '' },
      compilerMessages: [],
      steps: [],
    };

    /** Draw a frame, read it back and compare every pixel with the word block at `base`. */
    const drawAndCheck = async (step: string): Promise<StepRecord> => {
      instrumented.uploads.length = 0;
      const before = { ...instrumented.counts };
      instrumented.tableResources.add(bound.gpuResource(renderer));
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      instrumented.tableResources.add(bound.gpuResource(renderer));
      for (const [resource, bytes] of instrumented.uploads.splice(0)) {
        if (instrumented.tableResources.has(resource)) {
          instrumented.counts.tableWrites += 1;
          instrumented.counts.tableBytes += bytes;
        } else {
          instrumented.counts.otherWrites += 1;
          instrumented.counts.otherBytes += bytes;
        }
      }
      const readBack = (await renderer.readRenderTargetPixelsAsync(
        target,
        0,
        0,
        size,
        size,
      )) as Uint8Array<ArrayBuffer>;
      await instrumented.device.queue.onSubmittedWorkDone();
      const drawn = new Uint32Array(readBack.buffer, readBack.byteOffset, pixels);
      const words = bound.words();
      const base = bound.base.value;
      let mismatches = 0;
      for (let index = 0; index < pixels; index++) {
        if (drawn[index] !== words[base + index]) {
          mismatches += 1;
        }
      }
      const result: StepRecord = { step, counts: countsSince(before, instrumented.counts), mismatches };
      record.steps.push(result);
      return result;
    };

    beforeAll(async () => {
      instrumented = await createInstrumentedDevice();
      const { limits } = instrumented.device;
      for (const name of [
        'maxStorageBufferBindingSize',
        'maxBufferSize',
        'maxStorageBuffersPerShaderStage',
        'maxStorageBuffersInFragmentStage',
        'maxTextureDimension2D',
      ]) {
        if (typeof limits[name] === 'number') {
          record.limits[name] = limits[name];
        }
      }
      const canvas = document.createElement('canvas');
      renderer = new WebGPURenderer({
        canvas,
        device: instrumented.device as WebGpuRendererParameters['device'],
        antialias: false,
        samples: 0,
      });
      await renderer.init();
      renderer.setPixelRatio(1);
      renderer.setSize(size, size, false);
      renderer.toneMapping = NoToneMapping;
      target = new RenderTarget(size, size, { type: UnsignedByteType, depthBuffer: true });
      target.texture.colorSpace = NoColorSpace;
      camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 1;
      camera.updateMatrixWorld(true);
      bound = bindTable(binding, createWords(tableCase.words, 1));
      mesh = new Mesh(new PlaneGeometry(2, 2), bound.material);
      scene = new Scene();
      scene.add(mesh);
    });

    afterAll(async () => {
      evidence.push(record);
      bound.dispose();
      mesh.geometry.dispose();
      target.dispose();
      renderer.dispose();
      instrumented.device.destroy();
      if (inject('brepBindingEvidence') && evidence.length === tableCases.length * 2) {
        await commands.writeFile(
          '../../out/test-results/vitest-browser/brep-presenter-binding/binding.json',
          JSON.stringify(evidence, undefined, 2),
        );
      }
    });

    it('should compile in the scene pass and draw the word block exactly', async () => {
      const first = await drawAndCheck('first-frame');
      const shader = await renderer.debug.getShaderAsync(scene, camera, mesh);
      const fragment = shader.fragmentShader ?? '';
      record.shader = { vertex: shader.vertexShader ?? '', fragment };
      for (const { module } of instrumented.modules) {
        // oxlint-disable-next-line no-await-in-loop -- Messages of every module the device created, in order.
        const info = await module.getCompilationInfo();
        for (const message of info.messages) {
          record.compilerMessages.push({ type: message.type, message: message.message, line: message.lineNum });
        }
      }

      expect(instrumented.errors).toEqual([]);
      expect(record.compilerMessages.filter((message) => message.type === 'error')).toEqual([]);
      expect(first.mismatches).toBe(0);
      // The node builder kept the static body (it rewrites only the entry's signature line) and bound the block as the
      // binding under test.
      expect(fragment).toMatch(/fn tau_brep_probe\s*\(/);
      expect(fragment).toContain('sum += bitcast<f32>(tau_brep_word(');
      if (binding === 'storage') {
        expect(fragment).toMatch(/var<storage, read> tau_brep_words : tau_brep_wordsStruct;/);
        expect(fragment).toContain('value : array< u32 >');
      } else {
        expect(fragment).toMatch(/var \w+ : texture_2d<u32>;/);
      }
      // Negative control: the device's compiler (Tint, in Chromium's Dawn) refuses the same fragment with the block's
      // name unbound, so an empty message list above is a verdict, not silence.
      instrumented.device.pushErrorScope('validation');
      const control = instrumented.device.createShaderModule({
        code: fragment.replace(
          /tau_brep_word\(([^)]*)\) -> u32 {/,
          'tau_brep_word($1) -> u32 { return tau_brep_unbound;',
        ),
      });
      const scoped = instrumented.device.popErrorScope();
      const controlInfo = await control.getCompilationInfo();
      expect(controlInfo.messages.some((message: { type: string }) => message.type === 'error')).toBe(true);
      expect(await scoped).not.toBeNull();
      expect(instrumented.errors).toEqual([]);
      // The cold frame uploads the block once and nothing more for the table.
      expect(first.counts.tableBytes).toBe(tableCase.words * 4);
    });

    it('should draw a second frame with no creation and no table upload', async () => {
      const again = await drawAndCheck('unchanged-frame');

      expect(again.mismatches).toBe(0);
      expect(again.counts).toMatchObject({
        shaderModules: 0,
        renderPipelines: 0,
        computePipelines: 0,
        bindGroups: 0,
        buffers: 0,
        textures: 0,
        tableWrites: 0,
      });
    });

    it('should apply a sub-range write of a few hundred words with no shader module or pipeline', async () => {
      const start = tableCase.words - stepWords - 7;
      const values = createWords(start + stepWords, 2).subarray(start, start + stepWords);
      bound.writeRange(start, values);
      // Probe the tail of the block, where the changed words are.
      bound.base.value = tableCase.words - pixels;
      const step = await drawAndCheck('sub-range-write');

      expect(step.mismatches).toBe(0);
      expect(step.counts).toMatchObject({ shaderModules: 0, renderPipelines: 0, computePipelines: 0 });
      if (binding === 'storage') {
        // One `writeBuffer` of exactly the changed words.
        expect(step.counts).toMatchObject({ tableWrites: 1, tableBytes: stepWords * 4, bindGroups: 0, buffers: 0 });
      } else {
        // Three's WebGPU texture upload ignores update ranges: the whole block goes again.
        expect(step.counts).toMatchObject({ tableWrites: 1, tableBytes: tableCase.words * 4, textures: 0 });
      }
    });

    it('should move the probe by a uniform write alone', async () => {
      bound.base.value = recordWords + 1234;
      const step = await drawAndCheck('uniform-write');

      expect(step.mismatches).toBe(0);
      expect(step.counts).toMatchObject({
        shaderModules: 0,
        renderPipelines: 0,
        computePipelines: 0,
        bindGroups: 0,
        tableWrites: 0,
      });
    });

    it('should replace the table with another of the same size with no shader module or pipeline', async () => {
      bound.replace(createWords(tableCase.words, 3));
      const step = await drawAndCheck('replace-same-size');

      expect(step.mismatches).toBe(0);
      expect(step.counts).toMatchObject({ shaderModules: 0, renderPipelines: 0, computePipelines: 0 });
      expect(step.counts.tableBytes).toBe(tableCase.words * 4);
    });

    it('should grow the table with no shader module or pipeline', async () => {
      const grown = tableCase.words * 2;
      bound.replace(createWords(grown, 4));
      bound.base.value = grown - pixels;
      const step = await drawAndCheck('replace-grown');

      expect(step.mismatches).toBe(0);
      expect(step.counts).toMatchObject({ shaderModules: 0, renderPipelines: 0, computePipelines: 0 });
      expect(step.counts.tableBytes).toBe(grown * 4);
      expect(instrumented.errors).toEqual([]);
    });
  });
});
