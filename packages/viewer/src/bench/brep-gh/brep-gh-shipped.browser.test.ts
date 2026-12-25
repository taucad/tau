/**
 * Hardware bench kit (W20): the shipped technique in the bench's host. The shader text is the presenter's own
 * (`brepTableLibrary` and its entries), the two storage blocks are packed by the presenter's own loader
 * (`loadBrepTable`) and the grids are its own geometry (`gridAttributes`), all imported: only the entry points that
 * write the bench's G-buffer are here, because Three's node builder generates the viewer's. So a row times the
 * intersection, trim and grid code that ships, at the same targets and shading as the bench's other rows; it does not
 * time Three's lighting.
 *
 * Under a cut (H4) the same functions run behind the section's clip, and a second pass counts the crossings of the
 * exact faces and of the evaluated grids, trim-tested, as the mesh frame counts triangles (PA-4 § 2). The viewer has no
 * such pass yet (W42): these entry points are the bench's, on pipelines of their own, so the plain rows do not pay.
 */

// oxlint-disable no-bitwise -- Buffer usage flags.

import { gridAttributes } from '#graphics/three/materials/brep-table-presenter.node.js';
import { brepHostCapacity, loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableDeviceLimits, BrepTablePackCounts } from '#graphics/three/materials/brep-table-pack.js';
import {
  brepGridLevels,
  brepTableCornerEntry,
  brepTableGridDrawEntry,
  brepTableGridInsideEntry,
  brepTableGridVertexEntry,
  brepTableHitEntry,
  brepTableLibrary,
} from '#graphics/three/materials/brep-table-wgsl.js';
import { boxTriangles, sectionWgsl } from '#bench/brep-gh/brep-gh-wgsl.browser.test.js';
import { bufferUsage, shaderStage } from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';
import type {
  GpuBindGroup,
  GpuBindGroupLayout,
  GpuBuffer,
  GpuDescriptor,
  GpuDevice,
  GpuRenderPassEncoder,
  GpuRenderPipeline,
} from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';

/** The presenter's text under the bench's entry points. */
export const shippedWgsl = /* wgsl */ `
struct Cam { viewProj: mat4x4f, eye: vec4f, right: vec4f, up: vec4f, fwd: vec4f, viewport: vec4f }
struct Block { value: array<u32> }
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> tau_brep_words: Block;
@group(0) @binding(2) var<storage, read> tau_brep_host: Block;
// The section's half-spaces, of which none is in use: private, so the bench binds nothing for them.
struct Section { value: array<vec4f, 8> }
var<private> tauSectionFirst: Section;
var<private> tauSectionSecond: Section;
${brepTableLibrary}
${brepTableCornerEntry}
${brepTableHitEntry}
${brepTableGridVertexEntry}
${brepTableGridDrawEntry}
${brepTableGridInsideEntry}
const BOX = array<u32, 36>(${boxTriangles().join('u, ')}u);
fn idOfDraw(draw: u32) -> u32 { let f = tb_face(draw); return ((f.part << 16u) | f.face) + 1u; }

struct ProxyOut { @builtin(position) pos: vec4f, @interpolate(flat) @location(0) draw: u32 }
@vertex fn vsProxy(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ProxyOut {
  let c = BOX[vi];
  let fraction = vec3f(f32(c & 1u), f32((c >> 1u) & 1u), f32((c >> 2u) & 1u));
  return ProxyOut(cam.viewProj * vec4f(tau_brep_corner_entry(ii, fraction, 0.0), 1.0), ii);
}
struct ProxyFragment { @builtin(frag_depth) depth: f32, @location(0) g0: vec4f, @location(1) id: u32 }
fn rayOf(pos: vec2f) -> vec3f {
  let ndc = vec2f(pos.x / cam.viewport.x * 2.0 - 1.0, 1.0 - pos.y / cam.viewport.y * 2.0);
  return normalize(cam.fwd.xyz + ndc.x * cam.right.w * cam.right.xyz + ndc.y * cam.up.w * cam.up.xyz);
}
fn nearOf(rd: vec3f) -> f32 { return cam.viewport.z / dot(rd, cam.fwd.xyz); }
fn proxyFragment(draw: u32, rd: vec3f, hit: vec4f) -> ProxyFragment {
  let clip = cam.viewProj * vec4f(cam.eye.xyz + rd * hit.x, 1.0);
  return ProxyFragment(clamp(clip.z / clip.w, 0.0, 1.0), hit, idOfDraw(draw));
}
@fragment fn fsProxy(in: ProxyOut) -> ProxyFragment {
  let rd = rayOf(in.pos.xy);
  let hit = tau_brep_hit_entry(in.draw, cam.eye.xyz, rd, nearOf(rd), cam.eye.xyz, rd, vec2f(0.0));
  if (hit.x < 0.0) { discard; }
  return proxyFragment(in.draw, rd, hit);
}

struct GridOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @interpolate(flat) @location(3) draw: u32,
}
@vertex fn vsGrid(@location(0) xy: vec3f, @builtin(instance_index) ii: u32) -> GridOut {
  let v = tau_brep_grid_vertex_entry(ii, xy.xy);
  return GridOut(cam.viewProj * vec4f(v[0], 1.0), v[0], v[1], v[2].xy, tau_brep_grid_draw_entry(ii));
}
struct GridFragment { @location(0) g0: vec4f, @location(1) id: u32 }
fn gridFragment(in: GridOut) -> GridFragment {
  let ray = in.world - cam.eye.xyz;
  let n = normalize(in.normal);
  return GridFragment(vec4f(length(ray), select(n, -n, dot(n, ray) > 0.0)), idOfDraw(in.draw));
}
@fragment fn fsGrid(in: GridOut) -> GridFragment {
  if (tau_brep_grid_inside_entry(in.draw, in.uv) < 0.5) { discard; }
  return gridFragment(in);
}
// The same frame for H7: the drawn point from the eye in place of the normal. A rasterizer moves the grid's corners to
// its own sub-pixel positions, so the point is not on the ray of the pixel's centre, and A2 needs the ray it is on.
@fragment fn fsGridCheck(in: GridOut) -> GridFragment {
  if (tau_brep_grid_inside_entry(in.draw, in.uv) < 0.5) { discard; }
  let ray = in.world - cam.eye.xyz;
  return GridFragment(vec4f(length(ray), ray), idOfDraw(in.draw));
}

// ------------------------------------------------------------------------------------------------ under a cut (H4)
const INF: f32 = 3.0e38;
${sectionWgsl}
fn countAt(pos: vec2f, draw: u32, n: u32) {
  if (n > 0u) { atomicAdd(&CNT[pixIndex(pos) * u32(SEC.hdr.z) + tb_face(draw).part], n); }
}
// The nearest hit the cut keeps. A piece removes one span of the ray, so past a removed hit the next is past its end.
@fragment fn fsProxyCut(in: ProxyOut) -> ProxyFragment {
  let rd = rayOf(in.pos.xy);
  var hit = tau_brep_hit_entry(in.draw, cam.eye.xyz, rd, nearOf(rd), cam.eye.xyz, rd, vec2f(0.0));
  if (hit.x >= 0.0 && removedW(cam.eye.xyz + rd * hit.x)) {
    let c = cutOf(cam.eye.xyz, rd);
    if (!c.ok) { discard; }
    hit = tau_brep_hit_entry(in.draw, cam.eye.xyz, rd, max(nearOf(rd), c.tExit), cam.eye.xyz, rd, vec2f(0.0));
  }
  if (hit.x < 0.0) { discard; }
  return proxyFragment(in.draw, rd, hit);
}
@fragment fn fsGridCut(in: GridOut) -> GridFragment {
  if (removedW(in.world) || tau_brep_grid_inside_entry(in.draw, in.uv) < 0.5) { discard; }
  return gridFragment(in);
}
// Every trimmed crossing of an analytic face from the eye on: past the cut's end in the low 16 bits, before it in the
// high ones, as the mesh's count. Each search starts just past the root before it: a plane has one, a quadric two and a
// torus four.
@fragment fn fsProxyCount(in: ProxyOut) {
  let rd = rayOf(in.pos.xy);
  let c = cutOf(cam.eye.xyz, rd);
  if (!c.ok) { return; }
  let f = tb_face(in.draw);
  let xf = tb_transform(f.instance);
  let frame = tb_frame(f);
  let along = tb_local_vector(frame, tb_xf_vector(xf + 12u, rd));
  let scale = length(along);
  if (scale == 0.0) { return; }
  let o = tb_local(frame, tb_xf_point(xf + 12u, cam.eye.xyz));
  let d = along / scale;
  var roots = 2u;
  var skip = 0.0;
  if (f.kind == 0u) { roots = 1u; }
  if (f.kind == 4u) {
    roots = 4u;
    // What the shipped torus search itself steps past a root outside the trims.
    skip = 3.2e-4 * (tb_f(f.surface + 12u) + tb_f(f.surface + 13u));
  }
  var start = 1.0e-4;
  var n = 0u;
  for (var k = 0u; k < roots; k++) {
    let t = tb_hit_local(f, o, d, start);
    if (t >= TB_INF) { break; }
    n += select(65536u, 1u, t / scale > c.tExit);
    start = t + max(skip, 1.0e-6 * t);
  }
  countAt(in.pos.xy, in.draw, n);
}
@fragment fn fsGridCount(in: GridOut) {
  let ray = in.world - cam.eye.xyz;
  let c = cutOf(cam.eye.xyz, normalize(ray));
  if (!c.ok || tau_brep_grid_inside_entry(in.draw, in.uv) < 0.5) { return; }
  countAt(in.pos.xy, in.draw, select(65536u, 1u, length(ray) > c.tExit));
}
`;

/** How the shipped programs draw: the shipped frame, H7's, the frame behind a cut, or the cut's crossing counts. */
export type ShippedPass = 'plain' | 'check' | 'cut' | 'count';

/** The shipped programs on one device. */
export type ShippedPrograms = Readonly<{
  modules: number;
  pipelines: number;
  milliseconds: number;
  /** Packs and uploads a table by the presenter's loader; throws with its refusal. */
  load: (bytes: Uint8Array<ArrayBuffer>, camera: GpuBuffer, section: GpuBuffer) => BrepTablePackCounts;
  draw: (pass: GpuRenderPassEncoder, which: ShippedPass) => void;
}>;

/**
 * Creates the shipped programs' module and pipelines (counted and timed apart from H5's, whose set is unchanged).
 *
 * @param device - The bench's device.
 * @param targets - The G-buffer's colour targets and depth state, and the count pass's depth state and bind group layout.
 * @param limits - The device's limits, for the loader's own checks.
 * @returns The programs.
 */
export const createShippedPrograms = async (
  device: GpuDevice,
  targets: Readonly<{
    color: GpuDescriptor[];
    depth: GpuDescriptor;
    countDepth: GpuDescriptor;
    count: GpuBindGroupLayout;
  }>,
  limits: BrepTableDeviceLimits,
): Promise<ShippedPrograms> => {
  const started = performance.now();
  const module = device.createShaderModule({ code: shippedWgsl });
  const { messages } = await module.getCompilationInfo();
  const failures = messages.filter((message) => message.type === 'error');
  if (failures.length > 0) {
    throw new Error(
      `The presenter's WGSL does not compile in the bench:\n${failures.map((m) => m.message).join('\n')}`,
    );
  }
  const visibility = shaderStage.vertex | shaderStage.fragment;
  const bindings = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility, buffer: { type: 'uniform' } },
      { binding: 1, visibility, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility, buffer: { type: 'uniform' } },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] });
  const countLayout = device.createPipelineLayout({ bindGroupLayouts: [bindings, targets.count] });
  const make = async (which: 'Proxy' | 'Grid', suffix: '' | 'Check' | 'Cut' | 'Count'): Promise<GpuRenderPipeline> =>
    device.createRenderPipelineAsync({
      layout: suffix === 'Count' ? countLayout : layout,
      vertex: {
        module,
        entryPoint: `vs${which}`,
        ...(which === 'Grid'
          ? { buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] }
          : {}),
      },
      fragment: { module, entryPoint: `fs${which}${suffix}`, targets: suffix === 'Count' ? [] : targets.color },
      // The presenter draws the boxes' back faces (`BackSide`) and both sides of a grid.
      primitive: { topology: 'triangle-list', cullMode: which === 'Proxy' ? 'front' : 'none' },
      depthStencil: suffix === 'Count' ? targets.countDepth : targets.depth,
    });
  const pair = async (
    suffix: '' | 'Cut' | 'Count',
  ): Promise<{ proxies: GpuRenderPipeline; grids: GpuRenderPipeline }> => {
    const [proxies, grids] = await Promise.all([make('Proxy', suffix), make('Grid', suffix)]);
    return { proxies, grids };
  };
  const [plain, cut, count, checkGrids] = await Promise.all([
    pair(''),
    pair('Cut'),
    pair('Count'),
    make('Grid', 'Check'),
  ]);
  const pipelines = { plain, cut, count, check: { proxies: plain.proxies, grids: checkGrids } };
  const milliseconds = performance.now() - started;

  const upload = (data: Uint32Array | Float32Array, usage: number, bytes = data.byteLength): GpuBuffer => {
    const buffer = device.createBuffer({ size: Math.ceil(bytes / 4) * 4, usage: usage | bufferUsage.copyDst });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  let levels: Array<{ vertices: GpuBuffer; indices: GpuBuffer; indexCount: number }> | undefined;
  let loaded: { counts: BrepTablePackCounts; group: GpuBindGroup; buffers: GpuBuffer[] } | undefined;
  return {
    modules: 1,
    pipelines: 7,
    milliseconds,
    load(bytes, camera, section) {
      const table = loadBrepTable(bytes, { limits });
      if (!table.ok) {
        throw new Error(`The presenter refuses the table: ${table.refusal.code}: ${table.refusal.message}`);
      }
      levels ??= brepGridLevels.map((cells) => {
        const { position, index } = gridAttributes(cells);
        // A 16-bit index buffer of an odd count is not a multiple of 4 bytes: widen it.
        const indices = Uint32Array.from(index.array);
        return {
          vertices: upload(position.array as Float32Array, bufferUsage.vertex),
          indices: upload(indices, bufferUsage.index),
          indexCount: indices.length,
        };
      });
      for (const buffer of loaded?.buffers ?? []) {
        buffer.destroy();
      }
      const { words, host, counts } = table.pack;
      const buffers = [
        upload(words, bufferUsage.storage),
        upload(host, bufferUsage.storage, brepHostCapacity(host.length) * 4),
      ];
      const group = device.createBindGroup({
        layout: bindings,
        entries: [camera, ...buffers, section].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      loaded = { counts, group, buffers };
      return counts;
    },
    draw(pass, which) {
      if (!loaded || !levels) {
        throw new Error('No table loaded for the shipped programs');
      }
      pass.setBindGroup(0, loaded.group);
      pass.setPipeline(pipelines[which].proxies);
      pass.draw(36, loaded.counts.analyticDraws);
      pass.setPipeline(pipelines[which].grids);
      let first = 0;
      for (const [level, instances] of loaded.counts.gridLevels.entries()) {
        if (instances > 0) {
          const { vertices, indices, indexCount } = levels[level]!;
          pass.setVertexBuffer(0, vertices);
          pass.setIndexBuffer(indices, 'uint32');
          pass.drawIndexed(indexCount, instances, 0, 0, first);
        }
        first += instances;
      }
    },
  };
};
