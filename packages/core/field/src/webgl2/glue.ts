import type { FieldProgram } from '#field-program.js';
import { createFieldGlue } from '#glue.js';

/** Bind group of the WebGL2 sampler's own resources; the contract glue holds group 0 (slots, view) and 2 (textures). */
export const glGroup = 1;

/** Byte size of `tau_Gl` (std140 and WGSL uniform layout agree on it). */
export const glUniformBytes = 48;

/** Fragment entry points of the WebGL2 sampler, in the order the sampler compiles them. */
export const glEntryPoints = ['tau_gl_sample', 'tau_gl_gradient', 'tau_gl_material'] as const;

/** One of {@link glEntryPoints}. */
export type GlEntryPoint = (typeof glEntryPoints)[number];

/**
 * Fragment entries of the WebGL2 sampler (blueprint WP-13, spike S-09), appended after the contract glue. WebGL2 has
 * no compute stage, so each pass draws one full-screen triangle into float render targets and reads them back. Each
 * entry calls `tau_bind()` first and reaches the module only through the glue's `tau_field`, `tau_gradient` and
 * `tau_material`, which pass the textures, so every pass binds them. The arithmetic matches the WebGPU sampler's
 * compute entries (`#gpu/mesh-glue.ts`) term for term, so a driver that rounds as WebGPU does gives the same bits.
 *
 * - `tau_gl_sample`: `field` at the grid nodes of several z-slices, tiled side by side in one target, one value per
 *   texel in the red channel. Tile `(tx, ty)` holds slice `z0 + tx + ty * tiles`.
 * - `tau_gl_gradient`: the unit gradient at listed points; point `i` is texel `(i % width, i / width)` of the points
 *   texture, and its result is the same texel of the target.
 * - `tau_gl_material`: `material` at listed points, `field` first at the same point; colour and roughness in the
 *   first target, metallic in the second.
 */
const glEntries = `
struct tau_Gl { origin: vec3f, cell: f32, nodes: vec3u, z0: u32, count: u32, tap: f32, width: u32, tiles: u32 }
@group(${String(glGroup)}) @binding(0) var<uniform> tau_gl: tau_Gl;
@group(${String(glGroup)}) @binding(1) var tau_gl_points: texture_2d<f32>;
@fragment fn tau_gl_sample(@builtin(position) position: vec4f) -> @location(0) vec4f {
  tau_bind();
  let pixel = vec2u(position.xy);
  let tile = pixel / tau_gl.nodes.xy;
  let node = pixel - tile * tau_gl.nodes.xy;
  let z = tau_gl.z0 + tile.x + tile.y * tau_gl.tiles;
  if (z >= tau_gl.nodes.z) { return vec4f(0.0); }
  let p = tau_gl.origin + vec3f(f32(node.x), f32(node.y), f32(z)) * tau_gl.cell;
  return vec4f(tau_field(p), 0.0, 0.0, 0.0);
}
fn tau_gl_point(position: vec4f) -> vec4f {
  let pixel = vec2u(position.xy);
  if (pixel.x + pixel.y * tau_gl.width >= tau_gl.count) { return vec4f(0.0); }
  return vec4f(textureLoad(tau_gl_points, vec2i(pixel), 0).xyz, 1.0);
}
@fragment fn tau_gl_gradient(@builtin(position) position: vec4f) -> @location(0) vec4f {
  tau_bind();
  let point = tau_gl_point(position);
  if (point.w < 0.5) { return vec4f(0.0); }
  let p = point.xyz;
  let g = tau_gradient(p);
  var d = g.xyz;
  if (!(g.w > 0.5)) { d = tau_taps(p, tau_gl.tap); }
  let l = length(d);
  var n = vec3f(0.0);
  if (l > 0.0) { n = d / l; }
  return vec4f(n, 0.0);
}
struct tau_GlSurface { @location(0) color: vec4f, @location(1) metallic: vec4f }
@fragment fn tau_gl_material(@builtin(position) position: vec4f) -> tau_GlSurface {
  tau_bind();
  let point = tau_gl_point(position);
  if (point.w < 0.5) { return tau_GlSurface(vec4f(0.0), vec4f(0.0)); }
  let p = point.xyz;
  _ = tau_field(p);
  let s = tau_material(p);
  return tau_GlSurface(vec4f(s.color, s.roughness), vec4f(s.metallic, 0.0, 0.0, 0.0));
}
`;

/**
 * The WGSL the WebGL2 sampler translates: `module.code`, the contract glue with slots and view in group 0 and
 * textures in group 2, and the three fragment entries in group 1. naga translates the whole unit once per entry, as
 * S-09 found that a module alone has no entry point to translate.
 */
export const createFieldGlShader = (program: FieldProgram): string =>
  `${program.module.code}\n${createFieldGlue(program)}\n${glEntries}`;

/** A vertex stage with no inputs and no outputs: one triangle that covers the viewport. */
export const glVertexShader = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
