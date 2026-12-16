import type { FieldProgram, FieldTexture, FieldTextureFormat, FieldUniformValue } from '#field-program.js';
import { FieldGpuError } from '#gpu/device.js';
import type { FieldSampler } from '#mesh/extract.js';
import type { FieldGrid } from '#mesh/grid.js';
import { checkFieldGridNodes } from '#mesh/grid.js';
import { decodeFieldTexels } from '#texels.js';
import { writeFieldUniforms } from '#uniforms.js';
import type { GlEntryPoint } from '#webgl2/glue.js';
import { createFieldGlShader, glEntryPoints, glGroup, glUniformBytes, glVertexShader } from '#webgl2/glue.js';

/** A resource binding naga reports for a translated uniform block or texture. @public */
export type FieldNagaBinding = Readonly<{ group: number; binding: number }>;

/** What naga's GLSL writer returns: the shader and its binding reflection. @public */
export type FieldGlslOutput = Readonly<{
  code: string;
  reflection: Readonly<{
    uniforms: Readonly<Record<string, FieldNagaBinding | undefined>>;
    textures: Readonly<Record<string, Readonly<{ texture?: FieldNagaBinding; sampler?: FieldNagaBinding }>>>;
  }>;
}>;

/** An object naga hands out and the caller frees. @public */
export type FieldNagaObject = Readonly<{ free: () => void }>;

/**
 * The three naga-wasm functions the WebGL2 sampler calls, from `naga-wasm` after its `init()`. Passed in, so this
 * package stays free of runtime dependencies and naga (790 KB gzip) loads only in sessions that need it.
 * @public
 */
export type FieldNaga<
  Module extends FieldNagaObject = FieldNagaObject,
  Info extends FieldNagaObject = FieldNagaObject,
> = Readonly<{
  parseWgsl: (source: string) => Module;
  validate: (module: Module) => Info;
  writeGlsl: (
    module: Module,
    info: Info,
    options: { version: '300 es'; stage: 'fragment'; entryPoint: string },
  ) => FieldGlslOutput;
}>;

/** Where the sampler gets its WebGL2 context: a canvas, or a context the caller made. @public */
export type FieldWebGl2Target =
  | Readonly<{
      getContext: (type: 'webgl2', options?: WebGLContextAttributes) => unknown;
    }>
  | WebGL2RenderingContext;

/** Options of {@link createFieldWebGl2Sampler}. @public */
export type FieldWebGl2SamplerOptions<
  Module extends FieldNagaObject = FieldNagaObject,
  Info extends FieldNagaObject = FieldNagaObject,
> = Readonly<{
  /** The grid to sample, from `planFieldGrid`. */
  grid: FieldGrid;
  /** The naga-wasm functions, initialised: they translate the module and the sampler's entries to GLSL ES 3.00. */
  naga: FieldNaga<Module, Info>;
  /** WebGL2 context source: a new `OffscreenCanvas` by default, which works in a worker. */
  target?: FieldWebGl2Target;
  /** Slot values, keyed by slot name; the artifact's own by default. */
  values?: Readonly<Record<string, FieldUniformValue>>;
  /** Clock value in seconds for a clocked module; `time.default` unless named (contract rule 11). */
  time?: number;
  /** Bytes of one float render target for grid sampling, 32 MiB by default. */
  slabBytes?: number;
  /** Stops the grid pass between draws, and each point pass before it starts. */
  signal?: AbortSignal;
}>;

/**
 * The WebGL2 half of a mesher job, for `extractFieldMesh`: the same shape as `createFieldGpuSampler`'s, so a caller
 * swaps one for the other. Holds the context's textures and programs until {@link destroy}.
 * @public
 */
export type FieldWebGl2Sampler = FieldSampler &
  Readonly<{
    /** Clock value the passes used, in seconds; 0 for a module with no clock. */
    time: number;
    /** The context's renderer string; determinism is per renderer and driver. */
    adapter: string;
    /** Releases the job's GL programs, textures and framebuffers, and the context when the sampler made it. */
    destroy: () => void;
  }>;

/** Byte size of the glue's `tau_View` and the offset of its `time` member. */
const viewBytes = 128;
const viewTimeOffset = 112;
/** Points per row of a point pass's textures, and rows per draw: 1,048,576 points per draw, as the WebGPU sampler. */
const pointsWidth = 1024;
const pointsRows = 1024;

const roundUp16 = (bytes: number): number => Math.max(16, Math.ceil(bytes / 16) * 16);

/** The message where neither WebGPU nor a WebGL2 float render target exists (blueprint Q13). @public */
export const fieldNeedsWebGpuMessage =
  'This field needs WebGPU: the browser has no WebGL2 float render target (EXT_color_buffer_float) to sample it with.';

const describe = (error: unknown): string => {
  const failure = error as { formatted?: unknown; message?: unknown } | undefined;
  return String(failure?.message ?? error).split('\n')[0]!;
};

type TextureUpload = Readonly<{
  internal: number;
  format: number;
  type: number;
  data: ArrayBufferView;
}>;

const textureUpload = (
  gl: WebGL2RenderingContext,
  format: FieldTextureFormat,
  bytes: Uint8Array<ArrayBuffer>,
): TextureUpload => {
  const halves = (): Uint16Array => new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  switch (format) {
    case 'r8unorm': {
      return {
        internal: gl.R8,
        format: gl.RED,
        type: gl.UNSIGNED_BYTE,
        data: bytes,
      };
    }
    case 'rgba8unorm': {
      return {
        internal: gl.RGBA8,
        format: gl.RGBA,
        type: gl.UNSIGNED_BYTE,
        data: bytes,
      };
    }
    case 'rgba8unorm-srgb': {
      return {
        internal: gl.SRGB8_ALPHA8,
        format: gl.RGBA,
        type: gl.UNSIGNED_BYTE,
        data: bytes,
      };
    }
    case 'r16float': {
      return {
        internal: gl.R16F,
        format: gl.RED,
        type: gl.HALF_FLOAT,
        data: halves(),
      };
    }
    case 'rgba16float': {
      return {
        internal: gl.RGBA16F,
        format: gl.RGBA,
        type: gl.HALF_FLOAT,
        data: halves(),
      };
    }
  }
};

const isContext = (target: FieldWebGl2Target): target is WebGL2RenderingContext =>
  typeof (target as Partial<WebGL2RenderingContext>).drawArrays === 'function';

const openContext = (target: FieldWebGl2Target | undefined): { gl: WebGL2RenderingContext; owned: boolean } => {
  if (target && isContext(target)) {
    return { gl: target, owned: false };
  }
  const source: Exclude<FieldWebGl2Target, WebGL2RenderingContext> | undefined =
    target ?? (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : undefined);
  let gl: WebGL2RenderingContext | undefined;
  try {
    gl = (source?.getContext('webgl2', {
      antialias: false,
      depth: false,
      stencil: false,
    }) ?? undefined) as WebGL2RenderingContext | undefined;
  } catch (error) {
    throw new FieldGpuError('GPU_UNAVAILABLE', `${fieldNeedsWebGpuMessage} WebGL2 failed: ${describe(error)}`, {
      cause: error,
    });
  }
  if (!gl) {
    throw new FieldGpuError('GPU_UNAVAILABLE', `${fieldNeedsWebGpuMessage} This host has no WebGL2 context.`);
  }
  return { gl, owned: target === undefined };
};

/**
 * Samples a field for the CPU mesher on a WebGL2-only host (blueprint WP-13, spike S-09): naga translates
 * `module.code` with the contract glue and three fragment entries to GLSL ES 3.00, and each pass draws into float
 * render targets (`EXT_color_buffer_float`) that are read back: the grid as tiled z-slices, then gradients and
 * materials at listed points. Slots, the clock (`time.default` unless named) and every texture are bound in every
 * pass; textures become translated sampler parameters with their own filter and address modes. Resolves once the
 * grid pass has filled `values`. Runs in a worker through `OffscreenCanvas`.
 *
 * Throws {@link FieldGpuError} `GPU_UNAVAILABLE` (its message says the field needs WebGPU) when the host has no
 * WebGL2 context or no float render target, and `GPU_FAILED` when naga or the driver refuses the shader or the
 * context is lost; `FieldMeshError` above the node ceiling.
 * @public
 */
export async function createFieldWebGl2Sampler<Module extends FieldNagaObject, Info extends FieldNagaObject>(
  program: FieldProgram,
  options: FieldWebGl2SamplerOptions<Module, Info>,
): Promise<FieldWebGl2Sampler> {
  const { grid, signal, naga, slabBytes = 33_554_432 } = options;
  const nodes = checkFieldGridNodes(grid.nodes);
  const time = options.time ?? program.time?.default ?? 0;
  if (!Number.isFinite(time)) {
    throw new RangeError(`time must be finite, got ${String(time)}`);
  }
  signal?.throwIfAborted();
  const { gl, owned: ownsContext } = openContext(options.target);
  if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new FieldGpuError('GPU_UNAVAILABLE', fieldNeedsWebGpuMessage);
  }
  const debug = (gl.getExtension('WEBGL_debug_renderer_info') ?? undefined) as
    | { UNMASKED_RENDERER_WEBGL: number }
    | undefined;
  const adapter = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? 'WebGL2');

  const cleanups: Array<() => void> = [];
  const destroy = (): void => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup();
    }
    if (ownsContext) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
  const checkLost = (what: string): void => {
    if (gl.isContextLost()) {
      throw new FieldGpuError('GPU_FAILED', `The WebGL2 context was lost during the ${what}.`);
    }
  };

  try {
    // Translate once per entry: naga's GLSL writer emits one complete shader per entry point.
    const translated = translate(naga, createFieldGlShader(program));
    const vertex = compile(gl, {
      type: gl.VERTEX_SHADER,
      source: glVertexShader,
      what: 'vertex stage',
    });
    cleanups.push(() => {
      gl.deleteShader(vertex);
    });
    const textures = program.textures ?? [];
    const pointsUnit = textures.length;

    // Uniform buffers: slots (when the module has some), the view block with the clock, and the sampler's block.
    const buffer = (bytes: number): WebGLBuffer => {
      const created = gl.createBuffer();
      cleanups.push(() => {
        gl.deleteBuffer(created);
      });
      gl.bindBuffer(gl.UNIFORM_BUFFER, created);
      gl.bufferData(gl.UNIFORM_BUFFER, roundUp16(bytes), gl.DYNAMIC_DRAW);
      return created;
    };
    const params = buffer(program.uniforms.byteLength);
    if (program.uniforms.members.length > 0) {
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, writeFieldUniforms(program, options.values ?? program.uniforms.values));
    }
    const view = new ArrayBuffer(viewBytes);
    const viewFloats = new Float32Array(view);
    viewFloats.set(program.bounds.min, 20);
    viewFloats.set(program.bounds.max, 24);
    new DataView(view).setFloat32(viewTimeOffset, time, true);
    const viewBuffer = buffer(viewBytes);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, view);
    const glBuffer = buffer(glUniformBytes);
    // Each block keeps one binding point for the whole job; a program maps its translated block names onto them.
    const blockSlots = new Map<string, number>([
      ['0:0', 0],
      ['0:1', 1],
      [`${String(glGroup)}:0`, 2],
    ]);
    for (const [slot, source] of [params, viewBuffer, glBuffer].entries()) {
      gl.bindBufferBase(gl.UNIFORM_BUFFER, slot, source);
    }
    const writeGl = (
      fields: Readonly<{
        z0?: number;
        count?: number;
        width?: number;
        tiles?: number;
      }>,
    ): void => {
      const bytes = new ArrayBuffer(glUniformBytes);
      const floats = new Float32Array(bytes);
      const words = new Uint32Array(bytes);
      floats.set(grid.origin, 0);
      floats[3] = grid.cell;
      words.set(grid.nodes, 4);
      words[7] = fields.z0 ?? 0;
      words[8] = fields.count ?? 0;
      floats[9] = grid.cell * 0.01;
      words[10] = fields.width ?? 0;
      words[11] = fields.tiles ?? 1;
      gl.bindBuffer(gl.UNIFORM_BUFFER, glBuffer);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, bytes);
    };

    // Module textures on units 0..n-1, each with a sampler object that carries its filter and address modes.
    for (const [index, texture] of textures.entries()) {
      bindFieldTexture(gl, { texture, unit: index }, cleanups);
    }
    const pointsTexture = gl.createTexture();
    cleanups.push(() => {
      gl.deleteTexture(pointsTexture);
    });

    // One program per entry, linked lazily: a mesh with no surface never runs the point passes.
    const programs = new Map<GlEntryPoint, WebGLProgram>();
    const programFor = (entryPoint: GlEntryPoint): WebGLProgram => {
      const existing = programs.get(entryPoint);
      if (existing) {
        return existing;
      }
      const { code, reflection } = translated.get(entryPoint)!;
      const fragment = compile(gl, {
        type: gl.FRAGMENT_SHADER,
        source: code,
        what: `${entryPoint} pass`,
      });
      const linked = gl.createProgram();
      cleanups.push(() => {
        gl.deleteProgram(linked);
      });
      gl.attachShader(linked, vertex);
      gl.attachShader(linked, fragment);
      gl.linkProgram(linked);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
        throw new FieldGpuError(
          'GPU_FAILED',
          `The driver refused to link the ${entryPoint} pass: ${gl.getProgramInfoLog(linked) ?? ''}`,
        );
      }
      gl.useProgram(linked);
      for (const [name, binding] of Object.entries(reflection.uniforms)) {
        const slot = binding ? blockSlots.get(`${String(binding.group)}:${String(binding.binding)}`) : undefined;
        const index = gl.getUniformBlockIndex(linked, name);
        if (slot !== undefined && index !== gl.INVALID_INDEX) {
          gl.uniformBlockBinding(linked, index, slot);
        }
      }
      for (const [name, { texture }] of Object.entries(reflection.textures)) {
        const location = gl.getUniformLocation(linked, name);
        if (texture && location !== null) {
          gl.uniform1i(location, texture.group === glGroup ? pointsUnit : texture.binding / 2);
        }
      }
      programs.set(entryPoint, linked);
      return linked;
    };

    const framebuffer = gl.createFramebuffer();
    cleanups.push(() => {
      gl.deleteFramebuffer(framebuffer);
    });
    const vertexArray = gl.createVertexArray();
    cleanups.push(() => {
      gl.deleteVertexArray(vertexArray);
    });
    const targets: WebGLTexture[] = [];
    const target = (index: number, width: number, height: number): void => {
      let created = targets[index];
      if (created) {
        gl.deleteTexture(created);
      }
      created = gl.createTexture();
      targets[index] = created;
      // A unit no shader reads, so a target never replaces a texture a pass samples.
      gl.activeTexture(gl.TEXTURE0 + pointsUnit + 1);
      gl.bindTexture(gl.TEXTURE_2D, created);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, created, 0);
    };
    cleanups.push(() => {
      for (const created of targets.splice(0)) {
        gl.deleteTexture(created);
      }
    });
    type Draw = Readonly<{
      entryPoint: GlEntryPoint;
      width: number;
      height: number;
      outputs: number;
    }>;
    const draw = ({ entryPoint, width, height, outputs }: Draw): Float32Array[] => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      for (let index = 0; index < outputs; index++) {
        target(index, width, height);
      }
      gl.drawBuffers(Array.from({ length: outputs }, (_, index) => gl.COLOR_ATTACHMENT0 + index));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new FieldGpuError('GPU_UNAVAILABLE', `${fieldNeedsWebGpuMessage} The float target is incomplete.`);
      }
      gl.useProgram(programFor(entryPoint));
      gl.viewport(0, 0, width, height);
      gl.bindVertexArray(vertexArray);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const read: Float32Array[] = [];
      for (let index = 0; index < outputs; index++) {
        gl.readBuffer(gl.COLOR_ATTACHMENT0 + index);
        const pixels = new Float32Array(4 * width * height);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);
        read.push(pixels);
      }
      const error = gl.getError();
      checkLost(`${entryPoint} pass`);
      if (error !== gl.NO_ERROR) {
        throw new FieldGpuError('GPU_FAILED', `The ${entryPoint} pass failed with GL error 0x${error.toString(16)}.`);
      }
      return read;
    };

    // The grid: z-slices tiled side by side in one target per draw, bounded by `slabBytes` and the texture size.
    const [nx, ny, nz] = grid.nodes;
    const maxSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    if (nx > maxSize || ny > maxSize) {
      throw new FieldGpuError(
        'GPU_FAILED',
        `A grid slice of ${String(nx)} x ${String(ny)} nodes exceeds this context's ${String(maxSize)}-texel targets.`,
      );
    }
    const tiles = Math.max(1, Math.floor(maxSize / nx));
    const perDraw = Math.max(1, Math.min(nz, Math.floor(slabBytes / (16 * nx * ny)), tiles * Math.floor(maxSize / ny)));
    const values = new Float32Array(nodes);
    for (let z0 = 0; z0 < nz; z0 += perDraw) {
      signal?.throwIfAborted();
      const depth = Math.min(perDraw, nz - z0);
      const across = Math.min(tiles, depth);
      const down = Math.ceil(depth / across);
      writeGl({ z0, tiles: across });
      const [pixels] = draw({
        entryPoint: 'tau_gl_sample',
        width: across * nx,
        height: down * ny,
        outputs: 1,
      });
      const rowWidth = across * nx;
      for (let slice = 0; slice < depth; slice++) {
        const tx = slice % across;
        const ty = Math.floor(slice / across);
        const base = (z0 + slice) * nx * ny;
        for (let y = 0; y < ny; y++) {
          const row = (ty * ny + y) * rowWidth + tx * nx;
          for (let x = 0; x < nx; x++) {
            values[base + y * nx + x] = pixels![4 * (row + x)]!;
          }
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- yields between draws so an abort or a worker message gets through
      await Promise.resolve();
    }

    // Point passes, one at a time, in chunks of `pointsWidth * pointsRows` points.
    let queue = Promise.resolve();
    const points =
      (entryPoint: 'tau_gl_gradient' | 'tau_gl_material', width: number) =>
      async (input: Float32Array): Promise<Float32Array> => {
        const previous = queue;
        let release = (): void => undefined;
        queue = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          signal?.throwIfAborted();
          if (!(input instanceof Float32Array) || input.length % 3 !== 0) {
            throw new TypeError('points must be a Float32Array of xyz triples');
          }
          const count = input.length / 3;
          const out = new Float32Array(width * count);
          for (let first = 0; first < count; first += pointsWidth * pointsRows) {
            const chunk = Math.min(pointsWidth * pointsRows, count - first);
            const columns = Math.min(pointsWidth, chunk);
            const rows = Math.ceil(chunk / columns);
            const texels = new Float32Array(4 * columns * rows);
            for (let index = 0; index < chunk; index++) {
              texels.set(input.subarray(3 * (first + index), 3 * (first + index) + 3), 4 * index);
            }
            gl.activeTexture(gl.TEXTURE0 + pointsUnit);
            gl.bindTexture(gl.TEXTURE_2D, pointsTexture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, columns, rows, 0, gl.RGBA, gl.FLOAT, texels);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.activeTexture(gl.TEXTURE0);
            writeGl({ count: chunk, width: columns });
            const read = draw({
              entryPoint,
              width: columns,
              height: rows,
              outputs: entryPoint === 'tau_gl_material' ? 2 : 1,
            });
            for (let index = 0; index < chunk; index++) {
              const at = width * (first + index);
              out[at] = read[0]![4 * index]!;
              out[at + 1] = read[0]![4 * index + 1]!;
              out[at + 2] = read[0]![4 * index + 2]!;
              if (width === 5) {
                out[at + 3] = read[0]![4 * index + 3]!;
                out[at + 4] = read[1]![4 * index]!;
              }
            }
          }
          return out;
        } finally {
          release();
        }
      };

    return {
      grid,
      values,
      time: program.time ? time : 0,
      adapter,
      gradients: points('tau_gl_gradient', 3),
      materials: points('tau_gl_material', 5),
      destroy,
    };
  } catch (error) {
    destroy();
    throw error;
  }
}

/** The GLSL naga writes for each entry, or `GPU_FAILED` with naga's first line. */
function translate<Module extends FieldNagaObject, Info extends FieldNagaObject>(
  naga: FieldNaga<Module, Info>,
  wgsl: string,
): Map<GlEntryPoint, FieldGlslOutput> {
  let module: Module | undefined;
  let info: Info | undefined;
  try {
    module = naga.parseWgsl(wgsl);
    info = naga.validate(module);
    const translated = new Map<GlEntryPoint, FieldGlslOutput>();
    for (const entryPoint of glEntryPoints) {
      translated.set(
        entryPoint,
        naga.writeGlsl(module, info, {
          version: '300 es',
          stage: 'fragment',
          entryPoint,
        }),
      );
    }
    return translated;
  } catch (error) {
    throw new FieldGpuError('GPU_FAILED', `naga could not translate the field to GLSL: ${describe(error)}`, {
      cause: error,
    });
  } finally {
    info?.free();
    module?.free();
  }
}

type Stage = Readonly<{ type: number; source: string; what: string }>;

function compile(gl: WebGL2RenderingContext, { type, source, what }: Stage): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new FieldGpuError('GPU_FAILED', `The WebGL2 context could not create the ${what} (context lost?).`);
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new FieldGpuError('GPU_FAILED', `The driver refused the ${what}: ${log.split('\n')[0] ?? ''}`);
  }
  return shader;
}

const wrapModes = (gl: WebGL2RenderingContext): Readonly<Record<FieldTexture['address'], number>> => ({
  repeat: gl.REPEAT,
  mirror: gl.MIRRORED_REPEAT,
  clamp: gl.CLAMP_TO_EDGE,
});

/** Uploads one module texture on unit `unit` with one mip level and a sampler object for its filter and address. */
function bindFieldTexture(
  gl: WebGL2RenderingContext,
  { texture, unit }: Readonly<{ texture: FieldTexture; unit: number }>,
  cleanups: Array<() => void>,
): void {
  const [width, height, depth] = texture.size;
  const upload = textureUpload(gl, texture.format, decodeFieldTexels(texture));
  const created = gl.createTexture();
  cleanups.push(() => {
    gl.deleteTexture(created);
  });
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (texture.dimension === '3d') {
    gl.bindTexture(gl.TEXTURE_3D, created);
    gl.texStorage3D(gl.TEXTURE_3D, 1, upload.internal, width, height, depth);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, width, height, depth, upload.format, upload.type, upload.data);
  } else {
    gl.bindTexture(gl.TEXTURE_2D, created);
    gl.texStorage2D(gl.TEXTURE_2D, 1, upload.internal, width, height);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, upload.format, upload.type, upload.data);
  }
  const sampler = gl.createSampler();
  cleanups.push(() => {
    gl.deleteSampler(sampler);
  });
  const wrap = wrapModes(gl)[texture.address];
  const filter = texture.filter === 'linear' ? gl.LINEAR : gl.NEAREST;
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, wrap);
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, wrap);
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_R, wrap);
  gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, filter);
  gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, filter);
  gl.bindSampler(unit, sampler);
  gl.activeTexture(gl.TEXTURE0);
}
