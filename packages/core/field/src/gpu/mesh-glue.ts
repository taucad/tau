import type { FieldProgram } from '#field-program.js';
import { createFieldGlue } from '#glue.js';

/** Bind group of the mesher's own resources; the contract glue holds group 0 (slots, view) and 2 (textures). */
export const meshGroup = 1;

/** Byte size of `tau_Mesh`. */
export const meshUniformBytes = 48;

/**
 * Compute entries of the mesher's GPU half, appended after the contract glue (which comes after `module.code`, so
 * module lines keep their numbers). Each entry calls `tau_bind()` first and reaches the module only through the
 * glue's `tau_field`, `tau_gradient` and `tau_material`, which pass the textures, so every pass binds them.
 *
 * - `tau_mesh_sample`: `field` at the grid nodes of one slab of z-slices.
 * - `tau_mesh_gradient`: the unit gradient at listed points, from the module's `gradient` entry where it answers
 *   (`w > 0.5`), else from the march core's four tetrahedral taps `tap` apart.
 * - `tau_mesh_material`: `material` at listed points, five floats each; `field` runs first at the same point, in the
 *   presenter's order, for a module whose material reads state its field writes.
 */
const meshEntries = `
struct tau_Mesh { origin: vec3f, cell: f32, nodes: vec3u, z0: u32, count: u32, tap: f32 }
@group(${String(meshGroup)}) @binding(0) var<uniform> tau_mesh: tau_Mesh;
@group(${String(meshGroup)}) @binding(1) var<storage, read> tau_points: array<f32>;
@group(${String(meshGroup)}) @binding(2) var<storage, read_write> tau_out: array<f32>;
@compute @workgroup_size(8, 8, 1) fn tau_mesh_sample(@builtin(global_invocation_id) id: vec3u) {
  tau_bind();
  if (id.x >= tau_mesh.nodes.x || id.y >= tau_mesh.nodes.y) { return; }
  let p = tau_mesh.origin + vec3f(f32(id.x), f32(id.y), f32(id.z + tau_mesh.z0)) * tau_mesh.cell;
  tau_out[id.x + tau_mesh.nodes.x * (id.y + tau_mesh.nodes.y * id.z)] = tau_field(p);
}
fn tau_mesh_point(i: u32) -> vec3f { return vec3f(tau_points[3u * i], tau_points[3u * i + 1u], tau_points[3u * i + 2u]); }
@compute @workgroup_size(64) fn tau_mesh_gradient(@builtin(global_invocation_id) id: vec3u) {
  tau_bind();
  if (id.x >= tau_mesh.count) { return; }
  let p = tau_mesh_point(id.x);
  let g = tau_gradient(p);
  var d = g.xyz;
  if (!(g.w > 0.5)) { d = tau_taps(p, tau_mesh.tap); }
  let l = length(d);
  var n = vec3f(0.0);
  if (l > 0.0) { n = d / l; }
  tau_out[3u * id.x] = n.x;
  tau_out[3u * id.x + 1u] = n.y;
  tau_out[3u * id.x + 2u] = n.z;
}
@compute @workgroup_size(64) fn tau_mesh_material(@builtin(global_invocation_id) id: vec3u) {
  tau_bind();
  if (id.x >= tau_mesh.count) { return; }
  let p = tau_mesh_point(id.x);
  _ = tau_field(p);
  let s = tau_material(p);
  tau_out[5u * id.x] = s.color.x;
  tau_out[5u * id.x + 1u] = s.color.y;
  tau_out[5u * id.x + 2u] = s.color.z;
  tau_out[5u * id.x + 3u] = s.roughness;
  tau_out[5u * id.x + 4u] = s.metallic;
}
`;

/**
 * The whole shader the mesher's GPU half compiles: `module.code`, the contract glue with slots and view in group 0
 * and textures in group 2, and the three mesher entries in group 1.
 */
export const createFieldMeshShader = (program: FieldProgram): string =>
  `${program.module.code}\n${createFieldGlue(program)}\n${meshEntries}`;
