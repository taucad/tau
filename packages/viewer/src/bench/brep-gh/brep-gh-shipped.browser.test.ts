/**
 * Hardware bench kit (W20): the shipped technique in the bench's host. The shader text is the presenter's own
 * (`brepTableLibrary` and its entries), the two storage blocks are packed by the presenter's own loader
 * (`loadBrepTable`) and the grids are its own geometry (`gridAttributes`), all imported: only the entry points that
 * write the bench's G-buffer are here, because Three's node builder generates the viewer's. So a row times the
 * intersection, trim and grid code that ships, at the same targets and shading as the bench's other rows; it does not
 * time Three's lighting.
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
import { boxTriangles } from '#bench/brep-gh/brep-gh-wgsl.browser.test.js';
import { bufferUsage, shaderStage } from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';
import type {
  GpuBindGroup,
  GpuBuffer,
  GpuDescriptor,
  GpuDevice,
  GpuRenderPassEncoder,
} from '#bench/brep-gh/brep-gh-webgpu.browser.test.js';

/** The presenter's text under the bench's entry points. */
export const shippedWgsl = /* wgsl */ `
struct Cam { viewProj: mat4x4f, eye: vec4f, right: vec4f, up: vec4f, fwd: vec4f, viewport: vec4f }
struct Block { value: array<u32> }
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> tau_brep_words: Block;
@group(0) @binding(2) var<storage, read> tau_brep_host: Block;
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
  return ProxyOut(cam.viewProj * vec4f(tau_brep_corner_entry(ii, fraction), 1.0), ii);
}
struct ProxyFragment { @builtin(frag_depth) depth: f32, @location(0) g0: vec4f, @location(1) id: u32 }
@fragment fn fsProxy(in: ProxyOut) -> ProxyFragment {
  let ndc = vec2f(in.pos.x / cam.viewport.x * 2.0 - 1.0, 1.0 - in.pos.y / cam.viewport.y * 2.0);
  let rd = normalize(cam.fwd.xyz + ndc.x * cam.right.w * cam.right.xyz + ndc.y * cam.up.w * cam.up.xyz);
  let hit = tau_brep_hit_entry(in.draw, cam.eye.xyz, rd, cam.viewport.z / dot(rd, cam.fwd.xyz));
  if (hit.x < 0.0) { discard; }
  let clip = cam.viewProj * vec4f(cam.eye.xyz + rd * hit.x, 1.0);
  return ProxyFragment(clamp(clip.z / clip.w, 0.0, 1.0), hit, idOfDraw(in.draw));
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
@fragment fn fsGrid(in: GridOut) -> GridFragment {
  if (tau_brep_grid_inside_entry(in.draw, in.uv) < 0.5) { discard; }
  let ray = in.world - cam.eye.xyz;
  let n = normalize(in.normal);
  return GridFragment(vec4f(length(ray), select(n, -n, dot(n, ray) > 0.0)), idOfDraw(in.draw));
}
`;

/** The shipped programs on one device. */
export type ShippedPrograms = Readonly<{
  modules: number;
  pipelines: number;
  milliseconds: number;
  /** Packs and uploads a table by the presenter's loader; throws with its refusal. */
  load: (bytes: Uint8Array<ArrayBuffer>, camera: GpuBuffer) => BrepTablePackCounts;
  draw: (pass: GpuRenderPassEncoder) => void;
}>;

/**
 * Creates the shipped programs' module and pipelines (counted and timed apart from H5's, whose set is unchanged).
 *
 * @param device - The bench's device.
 * @param targets - The G-buffer's colour targets and depth state.
 * @param limits - The device's limits, for the loader's own checks.
 * @returns The programs.
 */
export const createShippedPrograms = async (
  device: GpuDevice,
  targets: Readonly<{ color: GpuDescriptor[]; depth: GpuDescriptor }>,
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
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] });
  const [proxies, grids] = await Promise.all([
    device.createRenderPipelineAsync({
      layout,
      vertex: { module, entryPoint: 'vsProxy' },
      fragment: { module, entryPoint: 'fsProxy', targets: targets.color },
      // The presenter draws the boxes' back faces (`BackSide`).
      primitive: { topology: 'triangle-list', cullMode: 'front' },
      depthStencil: targets.depth,
    }),
    device.createRenderPipelineAsync({
      layout,
      vertex: {
        module,
        entryPoint: 'vsGrid',
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      fragment: { module, entryPoint: 'fsGrid', targets: targets.color },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: targets.depth,
    }),
  ]);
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
    pipelines: 2,
    milliseconds,
    load(bytes, camera) {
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
        entries: [camera, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      loaded = { counts, group, buffers };
      return counts;
    },
    draw(pass) {
      if (!loaded || !levels) {
        throw new Error('No table loaded for the shipped programs');
      }
      pass.setBindGroup(0, loaded.group);
      pass.setPipeline(proxies);
      pass.draw(36, loaded.counts.analyticDraws);
      pass.setPipeline(grids);
      let first = 0;
      for (const [level, count] of loaded.counts.gridLevels.entries()) {
        if (count > 0) {
          const { vertices, indices, indexCount } = levels[level]!;
          pass.setVertexBuffer(0, vertices);
          pass.setIndexBuffer(indices, 'uint32');
          pass.drawIndexed(indexCount, count, 0, 0, first);
        }
        first += count;
      }
    },
  };
};
