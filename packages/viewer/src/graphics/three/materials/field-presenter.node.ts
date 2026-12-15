/* oxlint-disable new-cap -- TSL's node factories (`Fn`) are capitalised. */
import {
  BackSide,
  BoxGeometry,
  ClampToEdgeWrapping,
  Data3DTexture,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  MirroredRepeatWrapping,
  NearestFilter,
  NoColorSpace,
  RGBAFormat,
  RedFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import { MeshStandardNodeMaterial, UniformNode } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  mix,
  normalViewGeometry,
  positionViewDirection,
  positionWorld,
  sampler,
  texture,
  texture3D,
  uniform,
  vec3,
  vec4,
  wgsl,
  wgslFn,
} from 'three/tsl';
import { decodeFieldTexels, fieldLimits } from '@taucad/field-core';
import type { FieldProgram, FieldTexture, FieldUniformType, FieldUniformValue } from '@taucad/field-core';
import { createFieldTraceSource } from '#graphics/three/materials/field-trace.js';
import { sceneTag } from '#graphics/three/utils/scene-tags.js';

/** Host march settings, fixed when the presenter is created. */
export type FieldPresenterOptions = Readonly<{
  /** Step cap, `fieldLimits.defaultSteps` by default and never above `fieldLimits.maximumSteps`. */
  maxSteps?: number;
  /** Hit distance in module millimetres. */
  hitEpsilon?: number;
  /** Finite-difference offset of the tap normal, in module millimetres. */
  normalEpsilon?: number;
}>;

/**
 * The viewer's presenter of one field module (blueprint section 4.4): a back-faced proxy box whose material
 * sphere-traces the module inside the scene pass, with Tau's lights, depth and normals.
 * @public
 */
export type FieldPresenter = Readonly<{
  /** The proxy box. Its local transform maps the unit box to `bounds` in module millimetres. */
  mesh: Mesh;
  material: MeshStandardNodeMaterial;
  /** The compile identity this presenter was built for. */
  moduleHash: string;
  /** Write slot values by slot name (already scaled). Creates no shader, pipeline or material. */
  writeValues: (values: Readonly<Record<string, FieldUniformValue>>) => void;
  /** Adopt a program with the same `module.hash`: values, bounds, step scale and textures. Throws on another hash. */
  adopt: (next: FieldProgram) => void;
  /** Set the clock slot in seconds; a program without `time` ignores it. */
  setTime: (seconds: number) => void;
  /** Set the matrix from module millimetres to world units; the host derives it from the box's parent. */
  setModuleToWorld: (matrix: Matrix4) => void;
  dispose: () => void;
}>;

const nodeType: Readonly<Record<FieldUniformType, string>> = {
  f32: 'float',
  i32: 'int',
  u32: 'uint',
  bool: 'uint',
  vec2f: 'vec2',
  vec3f: 'vec3',
  vec4f: 'vec4',
};

const wrapping = { repeat: RepeatWrapping, mirror: MirroredRepeatWrapping, clamp: ClampToEdgeWrapping } as const;

type CachedTexture = { texture: DataTexture | Data3DTexture; users: number };

/** One GPU texture per texture identity, shared between presenters and released with its last user. */
const textureCache = new Map<string, CachedTexture>();

const textureKey = (field: FieldTexture): string => `${field.hash}:${field.filter}:${field.address}`;

const createTexture = (field: FieldTexture): DataTexture | Data3DTexture => {
  const bytes = decodeFieldTexels(field);
  const half = field.format === 'r16float' || field.format === 'rgba16float';
  const data = half ? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2) : bytes;
  const format = field.format.startsWith('rgba') ? RGBAFormat : RedFormat;
  const type = half ? HalfFloatType : UnsignedByteType;
  const [width, height, depth] = field.size;
  const created =
    field.dimension === '3d'
      ? new Data3DTexture(data, width, height, depth)
      : new DataTexture(data, width, height, format, type);
  created.format = format;
  created.type = type;
  created.colorSpace = field.format === 'rgba8unorm-srgb' ? SRGBColorSpace : NoColorSpace;
  const filter = field.filter === 'linear' ? LinearFilter : NearestFilter;
  created.magFilter = filter;
  created.minFilter = filter;
  created.generateMipmaps = false;
  created.wrapS = wrapping[field.address];
  created.wrapT = wrapping[field.address];
  if (created instanceof Data3DTexture) {
    created.wrapR = wrapping[field.address];
  }
  created.unpackAlignment = 1;
  created.needsUpdate = true;
  return created;
};

const acquireTexture = (field: FieldTexture): DataTexture | Data3DTexture => {
  const key = textureKey(field);
  const cached = textureCache.get(key) ?? { texture: createTexture(field), users: 0 };
  cached.users += 1;
  textureCache.set(key, cached);
  return cached.texture;
};

const releaseTexture = (field: FieldTexture): void => {
  const key = textureKey(field);
  const cached = textureCache.get(key);
  if (!cached) {
    return;
  }
  cached.users -= 1;
  if (cached.users <= 0) {
    cached.texture.dispose();
    textureCache.delete(key);
  }
};

/**
 * The number of field textures the viewer holds on the GPU. Test and diagnostics use only.
 *
 * @returns The count of distinct cached textures.
 * @public
 */
export const countFieldTextures = (): number => textureCache.size;

/**
 * Build the presenter for one field program. `module.code` enters verbatim through one `wgsl()` code node and the
 * generated glue through a second; `tau_trace` is the only entry. The node graph is branch-free (`mix` with 0 or 1
 * flags): Three assigns a variable where it is first used, so a hit first used inside a `select` branch would be
 * stale on the other branch.
 *
 * @param program - The checked field program.
 * @param options - Host march settings.
 * @returns The presenter.
 * @public
 */
export function createFieldPresenter(program: FieldProgram, options: FieldPresenterOptions = {}): FieldPresenter {
  const source = createFieldTraceSource(program);
  const moduleNode = wgsl(program.module.code);
  const glueNode = wgsl(source.glue, [moduleNode]);
  const trace = wgslFn(source.entry, [glueNode]);
  const hitNormalOf = wgslFn('fn tau_read_normal(hit: vec4f) -> vec3f { return tau_hit_normal_of(hit); }', [glueNode]);
  const hitColorOf = wgslFn('fn tau_read_color(hit: vec4f) -> vec3f { return tau_hit_color_of(hit); }', [glueNode]);
  const hitSurfaceOf = wgslFn('fn tau_read_surface(hit: vec4f) -> vec2f { return tau_hit_surface_of(hit); }', [
    glueNode,
  ]);

  // Module space (mm, +z up) to the scene's world. The host replaces it from the box's parent every frame.
  const moduleToWorldMatrix = new Matrix4().makeScale(0.001, 0.001, 0.001);
  const moduleToWorld = uniform(moduleToWorldMatrix.clone());
  const worldToModule = uniform(moduleToWorldMatrix.clone().invert());
  const boundsMin = uniform(new Vector3());
  const boundsMax = uniform(new Vector3());
  const march = uniform(
    new Vector4(options.hitEpsilon ?? 0.002, program.distance.stepScale, options.normalEpsilon ?? 0.02, 0),
  );
  const flags = uniform(new Vector4(program.distance.quality === 'unknown' ? 1 : 0, 0, 0, 0));
  const maxSteps = new UniformNode(
    Math.min(options.maxSteps ?? fieldLimits.defaultSteps, fieldLimits.maximumSteps),
    'uint',
  );
  const section = uniform(new Vector4(0, 0, 1, 0));
  const time = uniform(program.time?.default ?? 0);

  const slots: Record<string, UniformNode<string, number | Vector2 | Vector3 | Vector4>> = {};
  const slotArguments: Record<string, Node> = {};
  for (const [index, member] of program.uniforms.members.entries()) {
    const initial =
      member.type === 'vec2f'
        ? new Vector2()
        : member.type === 'vec3f'
          ? new Vector3()
          : member.type === 'vec4f'
            ? new Vector4()
            : 0;
    const node = new UniformNode<string, number | Vector2 | Vector3 | Vector4>(initial, nodeType[member.type]);
    slots[member.name] = node;
    slotArguments[source.slotParameters[index]!] = node;
  }

  let heldTextures = [...(program.textures ?? [])];
  const textureNodes = heldTextures.map((field) => {
    const value = acquireTexture(field);
    return value instanceof Data3DTexture ? texture3D(value) : texture(value);
  });
  const textureArguments: Record<string, Node> = {};
  for (const [index, names] of source.textureParameters.entries()) {
    textureArguments[names.texture] = textureNodes[index]!;
    textureArguments[names.sampler] = sampler(textureNodes[index]!);
  }

  const mesh = new Mesh(new BoxGeometry(1, 1, 1));
  mesh.name = 'TauFieldPresenter';
  // The box is a proxy, not geometry: nothing ray-casts against it, and it casts no ground shadow.
  mesh.raycast = () => undefined;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData[sceneTag.fieldPresentation] = true;

  // 1 for an orthographic camera, 0 for a perspective one: one shader serves both, the ray is chosen at run time.
  const orthographic = uniform(0).onRenderUpdate(({ camera }) =>
    (camera as Partial<{ isOrthographicCamera: boolean }> | undefined)?.isOrthographicCamera ? 1 : 0,
  );
  const back = worldToModule.mul(vec4(positionWorld, 1)).xyz.toVar('tauBoxBack');
  const eye = worldToModule.mul(vec4(cameraPosition, 1)).xyz.toVar('tauEye');
  const forward = worldToModule
    .mul(cameraWorldMatrix.mul(vec4(0, 0, -1, 0)))
    .xyz.normalize()
    .toVar('tauForward');
  const span = boundsMax.sub(boundsMin).length().toVar('tauSpan');
  const toBack = back.sub(eye).toVar('tauToBack');
  const rd = mix(toBack.normalize(), forward, orthographic).toVar('tauRayDirection');
  const ro = mix(eye, back.sub(forward.mul(span)), orthographic).toVar('tauRayOrigin');
  const far = mix(toBack.length(), span.mul(2), orthographic).toVar('tauRayFar');
  const hit = (
    trace({
      ro,
      rd,
      tFar: far,
      boundsMin,
      boundsMax,
      march,
      flags,
      maxSteps,
      section,
      ...(program.time ? { clock: time } : {}),
      ...slotArguments,
      ...textureArguments,
    }) as unknown as Node<'vec4'>
  ).toVar('tauHit');
  const point = ro.add(rd.mul(hit.x)).toVar('tauHitPoint');
  const world = moduleToWorld.mul(vec4(point, 1)).xyz.toVar('tauHitWorld');
  const view = cameraViewMatrix.mul(vec4(world, 1)).xyz.toVar('tauHitView');
  // Normals transform by the inverse transpose; the module-to-world matrix is a similarity, so its rotation will do.
  const normalWorld = moduleToWorld.mul(vec4(hitNormalOf({ hit }) as unknown as Node<'vec3'>, 0)).xyz;
  const normal = cameraViewMatrix.mul(vec4(normalWorld, 0)).xyz.normalize().toVar('tauHitNormalView');

  const material = new MeshStandardNodeMaterial({ side: BackSide });
  material.name = 'TauFieldPresenter';
  material.maskNode = hit.y.greaterThan(0.5);
  material.colorNode = Fn(() => {
    // Lighting reads the view direction of the marched hit, not of the proxy box fragment.
    positionViewDirection.assign(mix(view.negate().normalize(), vec3(0, 0, 1), orthographic));
    // Three derives extra specular roughness from screen-space derivatives of the geometry normal; the proxy box's
    // is constant, so the marched normal takes its place.
    normalViewGeometry.assign(normal);
    return hitColorOf({ hit }) as unknown as Node<'vec3'>;
  })();
  const surface = (): Node<'vec2'> => hitSurfaceOf({ hit }) as unknown as Node<'vec2'>;
  material.roughnessNode = Fn(() => surface().x)();
  material.metalnessNode = Fn(() => surface().y)();
  material.normalNode = Fn(() => normal)();
  // The camera's projection matrix already carries the renderer's convention (reversed-Z, WebGPU clip range).
  material.depthNode = Fn(() => {
    const clip = cameraProjectionMatrix.mul(vec4(view, 1));
    return clip.z.div(clip.w);
  })();
  mesh.material = material;

  const writeBounds = (bounds: FieldProgram['bounds']): void => {
    const [x0, y0, z0] = bounds.min;
    const [x1, y1, z1] = bounds.max;
    boundsMin.value.set(x0, y0, z0);
    boundsMax.value.set(x1, y1, z1);
    // The unit box becomes the bounds box in module millimetres; setModuleToWorld places module space.
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    mesh.scale.set(Math.max(x1 - x0, 1e-6), Math.max(y1 - y0, 1e-6), Math.max(z1 - z0, 1e-6));
    mesh.updateMatrix();
  };

  const writeValues = (values: Readonly<Record<string, FieldUniformValue>>): void => {
    for (const [name, value] of Object.entries(values)) {
      const slot = slots[name];
      if (!slot) {
        throw new Error(`The field module has no slot named ${name}.`);
      }
      if (typeof value === 'boolean') {
        slot.value = value ? 1 : 0;
      } else if (typeof value === 'number') {
        slot.value = value;
      } else if (typeof slot.value !== 'number') {
        slot.value.fromArray(value);
      }
    }
  };

  const adopt = (next: FieldProgram): void => {
    if (next.module.hash !== program.module.hash) {
      throw new Error('A field program with another module.hash needs a new presenter.');
    }
    writeValues(next.uniforms.values);
    writeBounds(next.bounds);
    march.value.y = next.distance.stepScale;
    flags.value.x = next.distance.quality === 'unknown' ? 1 : 0;
    const nextTextures = next.textures ?? [];
    for (const [index, field] of nextTextures.entries()) {
      const held = heldTextures[index];
      if (held && textureKey(held) === textureKey(field)) {
        continue;
      }
      // An equal module hash keeps the dimension, so only the texels or the sampler state changed: one upload.
      const node = textureNodes[index];
      if (node) {
        node.value = acquireTexture(field);
      }
      if (held) {
        releaseTexture(held);
      }
    }
    heldTextures = [...nextTextures];
  };
  adopt(program);

  return {
    mesh,
    material,
    moduleHash: program.module.hash,
    writeValues,
    adopt,
    setTime(seconds) {
      time.value = seconds;
    },
    setModuleToWorld(matrix) {
      if (moduleToWorld.value.equals(matrix)) {
        return;
      }
      moduleToWorld.value.copy(matrix);
      worldToModule.value.copy(matrix).invert();
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
      for (const field of heldTextures) {
        releaseTexture(field);
      }
      heldTextures = [];
    },
  };
}
