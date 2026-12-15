// SPIKE(wgsl-field): disposable presenter for spikes S-02, S-03 and S-08 of
// Named *.browser.test.ts although it holds no tests: the shader inventory test (apps/ui shader-policy.test.ts) scans every
// other .ts file under packages/viewer/src as production, and the jsdom unit run excludes this suffix.
// docs/research/wgsl-kernel-gpu-render-output-blueprint.md. Not production code, not a registered shader site.
//
// A proxy box NodeMaterial that sphere-traces a contract v0 field module inside the scene pass:
// - `module.code` enters verbatim through `wgsl()`; generated glue is a second code node that includes it;
// - one `wgslFn` entry (`tau_trace`) assigns the private slots, clips the ray to `bounds` and to an optional section
//   plane, marches, and stores normal and material in glue-owned private variables;
// - depth is written through `depthNode` by projecting the hit with the camera's own projection matrix, which carries
//   the renderer's depth convention (reversed-Z on WebGPU);
// - the view normal goes to `normalNode` (the MRT normal target reads the global `normalView`);
// - colour, roughness and metalness feed `MeshStandardNodeMaterial`, so lights, environment and tone mapping are the host's.
/* oxlint-disable new-cap, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any -- spike: TSL fluent API is untyped */
import { BackSide, BoxGeometry, Matrix4, Mesh, NoBlending, Vector2, Vector3, Vector4 } from 'three';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  normalViewGeometry,
  positionViewDirection,
  positionWorld,
  step,
  mix,
  uniform,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';

export type FieldUniform = Readonly<{
  name: string;
  type: 'f32' | 'i32' | 'u32' | 'bool' | 'vec2f' | 'vec3f' | 'vec4f';
  offset: number;
  size: number;
  pointer: string;
  scale: number;
}>;

export type FieldProgram = Readonly<{
  version: number;
  requires: readonly string[];
  module: Readonly<{
    code: string;
    entries: Readonly<{ field: string; material?: string; gradient?: string }>;
    hash: string;
  }>;
  uniforms: Readonly<{
    members: readonly FieldUniform[];
    byteLength: number;
    values: Readonly<Record<string, number | boolean | readonly number[]>>;
    hash: string;
  }>;
  frame: Readonly<{ length: string; up: string }>;
  bounds: Readonly<{ min: readonly number[]; max: readonly number[] }>;
  distance: Readonly<{ quality: string; stepScale: number }>;
  parts: ReadonlyArray<Readonly<{ id: string; name: string }>>;
}>;

type SlotValue = number | boolean | readonly number[];

/** The answer of {@link planFieldPreview}: write uniforms, or run the kernel. */
export type FieldPreviewPlan =
  | Readonly<{ lane: 'uniforms'; values: Readonly<Record<string, number | boolean>> }>
  | Readonly<{ lane: 'evaluate'; structural: readonly string[] }>;

/**
 * Minimal `planFieldPreview` (blueprint section 4.3): pure, no GPU. Every changed pointer needs a slot and a number or
 * boolean value; otherwise the change takes the evaluate lane.
 * @param program - The field artifact on screen.
 * @param parameters - Changed parameters keyed by JSON pointer (`/width`) or by bare name (`width`).
 * @returns The lane and, for the uniform lane, slot values (parameter value times `scale`).
 */
export const planFieldPreview = (
  program: FieldProgram,
  parameters: Readonly<Record<string, unknown>>,
): FieldPreviewPlan => {
  const values: Record<string, number | boolean> = {};
  const structural: string[] = [];
  for (const [key, value] of Object.entries(parameters)) {
    const pointer = key.startsWith('/') ? key : `/${key}`;
    const member = program.uniforms.members.find((candidate) => candidate.pointer === pointer);
    if (!member || (typeof value !== 'number' && typeof value !== 'boolean')) {
      structural.push(pointer);
    } else if (typeof value === 'boolean') {
      values[member.name] = value;
    } else if (Number.isFinite(value)) {
      values[member.name] = value * member.scale;
    } else {
      structural.push(pointer);
    }
  }
  return structural.length > 0 ? { lane: 'evaluate', structural } : { lane: 'uniforms', values };
};

const argumentType = (type: FieldUniform['type']): string => (type === 'bool' ? 'u32' : type);
const nodeType = (type: FieldUniform['type']): string =>
  ({ f32: 'float', i32: 'int', u32: 'uint', bool: 'uint', vec2f: 'vec2', vec3f: 'vec3', vec4f: 'vec4' })[type];

/**
 * Generate the host glue for a program: glue-owned private results, the normal loop and the one traced entry.
 * Everything here depends only on `module.entries` and `uniforms.members`, the inputs of `module.hash`.
 * @param program - The field artifact.
 * @returns The glue code node source and the entry function source.
 */
export const createFieldGlue = (program: FieldProgram): Readonly<{ glue: string; entry: string }> => {
  const { field, material, gradient } = program.module.entries;
  const finiteDifference = `
  var n = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let k = vec3f(f32(((i + 3u) >> 1u) & 1u), f32((i >> 1u) & 1u), f32(i & 1u)) * 2.0 - 1.0;
    n += k * ${field}(p + k * e);
  }
  return normalize(n);`;
  const glue = `
// ---- host glue (spike), generated from the manifest ----
var<private> tau_hit_normal: vec3f;
var<private> tau_hit_color: vec3f;
var<private> tau_hit_surface: vec2f;
fn tau_field_normal(p: vec3f, e: f32) -> vec3f {${
    gradient
      ? `
  let g = ${gradient}(p);
  if (g.w > 0.5) { return normalize(g.xyz); }`
      : ''
  }${finiteDifference}
}
fn tau_hit_normal_of(hit: vec4f) -> vec3f { return tau_hit_normal; }
fn tau_hit_color_of(hit: vec4f) -> vec3f { return tau_hit_color; }
fn tau_hit_surface_of(hit: vec4f) -> vec2f { return tau_hit_surface; }
`;
  const slots = program.uniforms.members;
  const entry = `fn tau_trace(
  ro: vec3f, rd: vec3f, t_far: f32, bounds_min: vec3f, bounds_max: vec3f,
  march: vec4f, max_steps: u32, section: vec4f${slots.map((slot) => `, tau_s_${slot.name}: ${argumentType(slot.type)}`).join('')}
) -> vec4f {
  ${slots.map((slot) => `${slot.name} = ${slot.type === 'bool' ? `tau_s_${slot.name} != 0u` : `tau_s_${slot.name}`};`).join(' ')}
  // march = (hit epsilon, step scale, normal epsilon, section enabled). Result = (t, kind, steps, 0); kind 0 miss, 1 surface, 2 section cap.
  let safe = select(rd, vec3f(1.0e-20), abs(rd) < vec3f(1.0e-20));
  let a = (bounds_min - ro) / safe;
  let b = (bounds_max - ro) / safe;
  let lo = min(a, b);
  let hi = max(a, b);
  var t0 = max(max(lo.x, max(lo.y, lo.z)), 0.0);
  var t1 = min(min(hi.x, min(hi.y, hi.z)), t_far);
  var capped = false;
  if (march.w > 0.5) {
    // The kept half-space is dot(section.xyz, p) <= section.w, in module space.
    let side = dot(section.xyz, ro + rd * t0) - section.w;
    let slope = dot(section.xyz, rd);
    let crossing = (section.w - dot(section.xyz, ro)) / select(slope, 1.0e-20, abs(slope) < 1.0e-20);
    if (side > 0.0) {
      if (slope >= 0.0) { return vec4f(t1, 0.0, 0.0, 0.0); }
      t0 = max(t0, crossing);
      capped = true;
    } else if (slope > 0.0) {
      t1 = min(t1, crossing);
    }
  }
  // A missed fragment keeps a finite normal: its helper invocations feed screen-space derivatives of hit neighbours.
  tau_hit_normal = -rd;
  var t = t0;
  var kind = 0.0;
  var steps = 0u;
  if (t0 <= t1) {
    for (var i = 0u; i < max_steps; i++) {
      let d = ${field}(ro + rd * t);
      steps = i;
      if (d < march.x) { kind = select(1.0, 2.0, capped && i == 0u); break; }
      t += d * march.y;
      if (t > t1) { break; }
    }
  }
  if (kind > 0.5) {
    let p = ro + rd * t;
    if (kind > 1.5) { tau_hit_normal = section.xyz; } else { tau_hit_normal = tau_field_normal(p, march.z); }
    ${
      material
        ? `let m = ${material}(p);
    tau_hit_color = m.color;
    tau_hit_surface = vec2f(m.roughness, m.metallic);`
        : `tau_hit_color = vec3f(0.6);
    tau_hit_surface = vec2f(0.5, 0.0);`
    }
  }
  return vec4f(t, kind, f32(steps), 0.0);
}`;
  return { glue, entry };
};

/** Options the spike fixes at creation; everything a same-hash artifact can change stays a uniform. */
export type FieldPresenterOptions = Readonly<{
  /** Host step cap, 256 by default, never above 1,024. */
  maxSteps?: number;
  /** Hit distance in module units. */
  hitEpsilon?: number;
  /** Finite-difference offset in module units. */
  normalEpsilon?: number;
}>;

/** What the spike harness drives. */
export type FieldPresenter = Readonly<{
  mesh: Mesh;
  material: MeshStandardNodeMaterial;
  pickMaterial: NodeMaterial;
  /** The compile identity this presenter was built for. */
  moduleHash: string;
  slots: Readonly<Record<string, { value: any }>>;
  maxSteps: { value: number };
  pickId: { value: number };
  /** Write slot values (already scaled), bounds and step scale. Never creates a shader, pipeline or material. */
  writeValues: (values: Readonly<Record<string, SlotValue>>) => void;
  /** Adopt an artifact with the same `module.hash`: values, bounds and step scale. Throws on a different hash. */
  adopt: (next: FieldProgram) => void;
  /** Section plane in world space: points with `dot(normal, p) > constant` are removed. `undefined` turns it off. */
  setSection: (plane: Readonly<{ normal: Vector3; constant: number }> | undefined) => void;
  dispose: () => void;
}>;

/**
 * Build the proxy box presenter for one field artifact.
 * @param program - The field artifact (contract v0 envelope).
 * @param options - Host march settings.
 * @returns The mesh, its beauty and pick materials, and the uniform handles.
 */
export const createFieldPresenter = (program: FieldProgram, options: FieldPresenterOptions = {}): FieldPresenter => {
  if (program.version !== 0 || program.requires.length > 0) {
    throw new Error('FIELD_PROGRAM_INVALID: unsupported version or requirement');
  }
  if (program.frame.length !== 'mm' || program.frame.up !== '+z') {
    throw new Error('FIELD_PROGRAM_INVALID: unsupported frame');
  }
  const { glue, entry } = createFieldGlue(program);
  const moduleNode = wgsl(program.module.code);
  const glueNode = wgsl(glue, [moduleNode]);
  const trace = wgslFn(entry, [glueNode]);
  const hitNormalOf = wgslFn('fn tau_read_normal(hit: vec4f) -> vec3f { return tau_hit_normal_of(hit); }', [glueNode]);
  const hitColorOf = wgslFn('fn tau_read_color(hit: vec4f) -> vec3f { return tau_hit_color_of(hit); }', [glueNode]);
  const hitSurfaceOf = wgslFn('fn tau_read_surface(hit: vec4f) -> vec2f { return tau_hit_surface_of(hit); }', [
    glueNode,
  ]);

  // Module space (mm, +z up) to Tau's world (1 m per unit, +z up): a uniform scale. Both frames are right-handed Z-up.
  const moduleToWorldMatrix = new Matrix4().makeScale(0.001, 0.001, 0.001);
  const moduleToWorld = uniform(moduleToWorldMatrix);
  const worldToModule = uniform(moduleToWorldMatrix.clone().invert());
  const boundsMin = uniform(new Vector3());
  const boundsMax = uniform(new Vector3());
  const march = uniform(
    new Vector4(options.hitEpsilon ?? 0.002, program.distance.stepScale, options.normalEpsilon ?? 0.02, 0),
  );
  const maxSteps = uniform(Math.min(options.maxSteps ?? 256, 1024), 'uint' as never);
  const section = uniform(new Vector4(0, 0, 1, 0));
  const slots: Record<string, { value: any }> = {};
  const slotArguments: Record<string, Node> = {};
  for (const member of program.uniforms.members) {
    const initial =
      member.type === 'vec2f'
        ? new Vector2()
        : member.type === 'vec3f'
          ? new Vector3()
          : member.type === 'vec4f'
            ? new Vector4()
            : 0;
    const node = uniform(initial as never, nodeType(member.type) as never);
    slots[member.name] = node as unknown as { value: any };
    slotArguments[`tau_s_${member.name}`] = node as unknown as Node;
  }

  const mesh = new Mesh(new BoxGeometry(1, 1, 1));
  mesh.name = 'TauFieldPresenterSpike';

  /**
   * One traced hit per fragment, shared by mask, depth, normal, colour and the pick output.
   *
   * No `select` here: Three generates `if` blocks for it and assigns a variable where it is first used, so a variable
   * first used inside a branch would be stale on the other branch. Branch-free `mix` keeps every first use at
   * function scope, whatever order the material builds its slots in.
   */
  const createHit = (): Readonly<{ mask: any; hit: any; view: any; world: any; orthographic: any; normal: any }> => {
    // 1 for an orthographic projection (its last element is 1), 0 for a perspective one.
    const orthographic = step(0.5, (cameraProjectionMatrix as any).element(3).element(3)).toVar('tauOrthographic');
    const back = (worldToModule as any).mul(vec4(positionWorld, 1)).xyz.toVar('tauBoxBack');
    const eye = (worldToModule as any).mul(vec4(cameraPosition, 1)).xyz.toVar('tauEye');
    const forward = (worldToModule as any)
      .mul((cameraWorldMatrix as any).mul(vec4(0, 0, -1, 0)))
      .xyz.normalize()
      .toVar('tauForward');
    const span = (boundsMax as any).sub(boundsMin).length().toVar('tauSpan');
    const toBack = back.sub(eye).toVar('tauToBack');
    const rd = mix(toBack.normalize(), forward, orthographic).toVar('tauRayDirection');
    const ro = mix(eye, back.sub(forward.mul(span)), orthographic).toVar('tauRayOrigin');
    const far = mix(toBack.length(), span, orthographic).toVar('tauRayFar');
    const hit = (trace as any)({
      ro,
      rd,
      t_far: far,
      bounds_min: boundsMin,
      bounds_max: boundsMax,
      march,
      max_steps: maxSteps,
      section,
      ...slotArguments,
    }).toVar('tauHit');
    const point = ro.add(rd.mul(hit.x)).toVar('tauHitPoint');
    const world = (moduleToWorld as any).mul(vec4(point, 1)).xyz.toVar('tauHitWorld');
    const view = (cameraViewMatrix as any).mul(vec4(world, 1)).xyz.toVar('tauHitView');
    const normalWorld = (moduleToWorld as any).mul(vec4((hitNormalOf as any)({ hit }), 0)).xyz;
    const normal = (cameraViewMatrix as any).mul(vec4(normalWorld, 0)).xyz.normalize().toVar('tauHitNormalView');
    return { mask: hit.y.greaterThan(0.5), hit, view, world, orthographic, normal };
  };
  const depthOf = (view: any): any => {
    // The camera's projection matrix already carries the renderer's convention (reversed-Z, WebGPU clip range).
    const clip = (cameraProjectionMatrix as any).mul(vec4(view, 1));
    return clip.z.div(clip.w);
  };

  const material = new MeshStandardNodeMaterial({ side: BackSide });
  material.name = 'TauFieldPresenterSpike';
  {
    const shared = createHit();
    material.maskNode = shared.mask;
    material.colorNode = Fn(() => {
      // Lighting reads the view direction of the marched hit, not of the proxy box fragment.
      (positionViewDirection as any).assign(mix(shared.view.negate().normalize(), vec3(0, 0, 1), shared.orthographic));
      // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the proxy box's
      // is constant, so the marched normal takes its place.
      (normalViewGeometry as any).assign(shared.normal);
      return (hitColorOf as any)({ hit: shared.hit });
    })();
    material.roughnessNode = Fn(() => (hitSurfaceOf as any)({ hit: shared.hit }).x)();
    material.metalnessNode = Fn(() => (hitSurfaceOf as any)({ hit: shared.hit }).y)();
    material.normalNode = Fn(() => shared.normal)();
    material.depthNode = Fn(() => depthOf(shared.view))();
  }

  // The pick variant mirrors `model-pick.node.ts`: `(pick id, world position)`, unclamped, no lighting.
  const pickId = uniform(0);
  const pickMaterial = new NodeMaterial();
  pickMaterial.name = 'TauFieldPickSpike';
  pickMaterial.side = BackSide;
  pickMaterial.blending = NoBlending;
  pickMaterial.transparent = false;
  pickMaterial.toneMapped = false;
  pickMaterial.fog = false;
  pickMaterial.lights = false;
  {
    const shared = createHit();
    pickMaterial.fragmentNode = Fn(() => {
      shared.mask.not().discard();
      return vec4(pickId, shared.world);
    })();
    pickMaterial.depthNode = Fn(() => depthOf(shared.view))();
  }
  mesh.material = material;

  const writeBounds = (bounds: FieldProgram['bounds']): void => {
    const [x0, y0, z0] = bounds.min as [number, number, number];
    const [x1, y1, z1] = bounds.max as [number, number, number];
    boundsMin.value.set(x0, y0, z0);
    boundsMax.value.set(x1, y1, z1);
    // The unit box becomes the bounds box, in world units.
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).applyMatrix4(moduleToWorldMatrix);
    mesh.scale.set(x1 - x0, y1 - y0, z1 - z0).multiplyScalar(0.001);
    mesh.updateMatrixWorld(true);
  };
  const writeValues = (values: Readonly<Record<string, SlotValue>>): void => {
    for (const [name, value] of Object.entries(values)) {
      const slot = slots[name];
      if (!slot) {
        throw new Error(`No slot named ${name}`);
      }
      if (typeof value === 'boolean') {
        slot.value = value ? 1 : 0;
      } else if (typeof value === 'number') {
        slot.value = value;
      } else {
        slot.value.fromArray(value);
      }
    }
  };
  const adopt = (next: FieldProgram): void => {
    if (next.module.hash !== program.module.hash) {
      throw new Error('A different module.hash needs a new presenter (compile lane)');
    }
    writeValues(next.uniforms.values);
    writeBounds(next.bounds);
    march.value.y = next.distance.stepScale;
  };
  adopt(program);

  return {
    mesh,
    material,
    pickMaterial,
    moduleHash: program.module.hash,
    slots,
    maxSteps: maxSteps as unknown as { value: number },
    pickId: pickId as unknown as { value: number },
    writeValues,
    adopt,
    setSection(plane) {
      if (!plane) {
        march.value.w = 0;
        return;
      }
      // World plane dot(n, x) = c becomes dot(n', p) = c' in module space, with x = M p.
      const normal = plane.normal.clone().transformDirection(moduleToWorldMatrix.clone().transpose());
      const scale = plane.normal
        .clone()
        .applyMatrix4(new Matrix4().copy(moduleToWorldMatrix).setPosition(0, 0, 0))
        .length();
      section.value.set(normal.x, normal.y, normal.z, plane.constant / scale);
      march.value.w = 1;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      pickMaterial.dispose();
    },
  };
};
