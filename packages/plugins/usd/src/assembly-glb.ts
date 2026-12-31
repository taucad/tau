/* eslint-disable @typescript-eslint/naming-convention -- glTF keys use standardized names. */
/**
 * Puts the meshes of parts together into one GLB without reading a vertex: it copies the parts of each file that are
 * used and counts their places anew. A part that stands in several places has one mesh and a node for each place. Only a
 * picture on a surface needs new vertices, because a CAD mesh has no place in a picture.
 */

import { formatNamedComponentId, formatNodeSelector, uniqueComponentId, uniqueShapeName } from '@taucad/geometry-core';
import type { GLTF } from '@gltf-transform/core';

import type { Look } from '#looks.js';
import { applyToPoint, identityMatrix, multiply, rotationOf, scaling, translation } from '#transform.js';
import type { Matrix, Vector } from '#transform.js';

/** One place where a mesh stands. */
export type Placement = Readonly<{
  /** The prim's own name, as a person reads it. */
  name: string;
  /** Path of the prim. */
  path: string;
  /** Which mesh, by its key in the meshes that are given. */
  mesh: string;
  /** From the mesh's frame to that of the assembly, both Y up and in metres. */
  matrix: Matrix;
  look?: Look;
}>;

/** A picture's bytes and what they are. */
export type AssemblyPicture = Readonly<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string }>;

/** All that an assembly shows. */
export type AssemblyInput = Readonly<{
  meshes: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
  placements: readonly Placement[];
  pictures: ReadonlyMap<string, AssemblyPicture>;
  /** Keep the line primitives, which are the parts' edges. */
  includeEdges: boolean;
}>;

type Json = Record<string, unknown>;
type Child = Readonly<{
  key: string;
  json: GLTF.IGLTF;
  binary: Uint8Array<ArrayBuffer>;
  /** What has been copied: kind and old place to the new place. */
  copied: Map<string, number>;
}>;

const triangleMode = 4;
const isTriangles = ({ mode }: GLTF.IMeshPrimitive): boolean => (mode ?? triangleMode) >= triangleMode;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readGlb = (key: string, bytes: Uint8Array<ArrayBuffer>): Child => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as GLTF.IGLTF;
  const start = 20 + jsonLength;
  const binary =
    start + 8 <= bytes.byteLength
      ? bytes.subarray(start + 8, start + 8 + view.getUint32(start, true))
      : new Uint8Array();
  return { key, json, binary, copied: new Map() };
};

const nodeMatrix = ({ matrix, translation: move, rotation, scale }: GLTF.INode): Matrix => {
  if (matrix) {
    return matrix;
  }
  const [x = 0, y = 0, z = 0, w = 1] = rotation ?? [];
  const [sx = 1, sy = 1, sz = 1] = scale ?? [];
  const [tx = 0, ty = 0, tz = 0] = move ?? [];
  return multiply(multiply(scaling([sx, sy, sz]), rotationOf([w, x, y, z])), translation([tx, ty, tz]));
};

/** Where a point of a surface lies on the side that it faces, in millimetres with Z up. */
const onSide = (point: Vector, normal: Vector): readonly [number, number] => {
  const [ax, ay, az] = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
  if (az >= ax && az >= ay) {
    return [point[0], point[1] * Math.sign(normal[2])];
  }
  return ax >= ay ? [point[1] * Math.sign(normal[0]), point[2]] : [-point[0] * Math.sign(normal[1]), point[2]];
};

class AssemblyWriter {
  private readonly json = {
    asset: { version: '2.0', generator: '@taucad/usd' },
    scene: 0,
    scenes: [{ nodes: [] as number[] }],
    nodes: [] as GLTF.INode[],
    meshes: [] as GLTF.IMesh[],
    accessors: [] as GLTF.IAccessor[],
    bufferViews: [] as GLTF.IBufferView[],
    materials: [] as GLTF.IMaterial[],
    textures: [] as GLTF.ITexture[],
    images: [] as GLTF.IImage[],
    samplers: [] as GLTF.ISampler[],
  };

  private readonly chunks: Array<Uint8Array<ArrayBuffer>> = [];
  private byteLength = 0;
  private readonly used = new Set<string>();
  private readonly required = new Set<string>();
  private readonly shared = new Map<string, number>();
  private readonly names = new Map<string, number>();
  private readonly ids = new Map<string, number>();
  readonly #input: AssemblyInput;

  public constructor(input: AssemblyInput) {
    this.#input = input;
  }

  public write(): Uint8Array<ArrayBuffer> {
    const { meshes, placements } = this.#input;
    const children = new Map<string, Child>();
    for (const placement of placements) {
      const bytes = meshes.get(placement.mesh);
      if (bytes) {
        const child = children.get(placement.mesh) ?? readGlb(placement.mesh, bytes);
        children.set(placement.mesh, child);
        this.place(child, placement);
      }
    }
    return this.finish();
  }

  private place(child: Child, placement: Placement): void {
    const { json } = child;
    const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? [];
    const meshNodes = (json.nodes ?? []).filter(({ mesh }) =>
      json.meshes?.[mesh ?? -1]?.primitives.some((primitive) => isTriangles(primitive)),
    ).length;
    const nodes = roots.flatMap((root) => this.node(child, root, identityMatrix, placement, meshNodes === 1) ?? []);
    if (nodes.length === 0) {
      return;
    }
    const top = this.json.nodes.push({
      name: placement.name,
      matrix: [...placement.matrix] as GLTF.INode['matrix'],
      children: nodes,
      extras: { usdPath: placement.path },
    });
    this.json.scenes[0]!.nodes.push(top - 1);
  }

  // oxlint-disable-next-line max-params -- What is copied, and where it goes, are different on every call.
  private node(child: Child, index: number, around: Matrix, placement: Placement, isOnly: boolean): number | undefined {
    const source = child.json.nodes![index]!;
    const own = nodeMatrix(source);
    const world = multiply(own, around);
    const mesh = source.mesh === undefined ? undefined : this.mesh(child, source.mesh, world, placement.look);
    const children = (source.children ?? []).flatMap((one) => this.node(child, one, world, placement, isOnly) ?? []);
    if (mesh === undefined && children.length === 0) {
      return undefined;
    }
    const isSolid = mesh !== undefined && this.json.meshes[mesh]!.primitives.some((one) => isTriangles(one));
    const place = this.json.nodes.length;
    const label = isOnly && isSolid ? placement.name : (source.name ?? '');
    const name = isSolid ? uniqueShapeName(label === '' ? placement.name : label, this.names) : label;
    const instancing = source.extensions?.['EXT_mesh_gpu_instancing'];
    const node: GLTF.INode = {
      ...(name === '' ? {} : { name }),
      ...(own.every((value, at) => value === identityMatrix[at]) ? {} : { matrix: [...own] as GLTF.INode['matrix'] }),
      ...(mesh === undefined ? {} : { mesh }),
      ...(children.length === 0 ? {} : { children }),
      ...(isSolid
        ? {
            extras: {
              tauComponentId: uniqueComponentId(
                formatNamedComponentId(name, place) ?? `component:node-${place}`,
                this.ids,
              ),
              tauComponentKind: 'part',
              tauComponentSelector: formatNodeSelector(place),
            },
          }
        : {}),
    };
    if (isObject(instancing) && isObject(instancing['attributes'])) {
      const attributes = this.accessors(child, instancing['attributes'] as Record<string, number>);
      node.extensions = { EXT_mesh_gpu_instancing: { attributes } };
      this.used.add('EXT_mesh_gpu_instancing');
      this.required.add('EXT_mesh_gpu_instancing');
    }
    return this.json.nodes.push(node) - 1;
  }

  /** The place of something that is copied once from each file. */
  // oxlint-disable-next-line max-params -- What is copied, and where it goes, are different on every call.
  private once(child: Child, kind: string, index: number, copy: () => number): number {
    const key = `${kind}/${index}`;
    const known = child.copied.get(key);
    if (known !== undefined) {
      return known;
    }
    const place = copy();
    child.copied.set(key, place);
    return place;
  }

  // oxlint-disable-next-line max-params -- What is copied, and where it goes, are different on every call.
  private mesh(child: Child, index: number, world: Matrix, look: Look | undefined): number | undefined {
    const source = child.json.meshes![index]!;
    const primitives = source.primitives.filter((primitive) => this.#input.includeEdges || isTriangles(primitive));
    if (primitives.length === 0) {
      return undefined;
    }
    const lookKey = look ? JSON.stringify(look) : '';
    return this.once(child, `mesh ${lookKey}`, index, () => {
      const copied = primitives.map((primitive) => this.primitive(child, primitive, world, look));
      const manifold = look?.picture ? undefined : source.extensions?.['EXT_mesh_manifold'];
      const mesh: GLTF.IMesh = { ...(source.name === undefined ? {} : { name: source.name }), primitives: copied };
      if (isObject(manifold) && isObject(manifold['manifoldPrimitive'])) {
        const { attributes, indices, ...rest } = manifold['manifoldPrimitive'] as unknown as GLTF.IMeshPrimitive;
        const { mergeIndices, mergeValues } = manifold;
        mesh.extensions = {
          EXT_mesh_manifold: {
            manifoldPrimitive: {
              ...rest,
              attributes: this.accessors(child, attributes),
              ...(indices === undefined ? {} : { indices: this.accessor(child, indices) }),
            },
            ...(typeof mergeIndices === 'number' ? { mergeIndices: this.accessor(child, mergeIndices) } : {}),
            ...(typeof mergeValues === 'number' ? { mergeValues: this.accessor(child, mergeValues) } : {}),
          },
        };
        this.used.add('EXT_mesh_manifold');
      }
      return this.json.meshes.push(mesh) - 1;
    });
  }

  // oxlint-disable-next-line max-params -- What is copied, and where it goes, are different on every call.
  private primitive(
    child: Child,
    source: GLTF.IMeshPrimitive,
    world: Matrix,
    look: Look | undefined,
  ): GLTF.IMeshPrimitive {
    const isPainted = look !== undefined && isTriangles(source);
    const doubleSided = child.json.materials?.[source.material ?? -1]?.doubleSided ?? source.material === undefined;
    const material = isPainted ? this.paint(look, doubleSided) : this.material(child, source.material);
    if (isPainted && look.picture && (source.mode ?? triangleMode) === triangleMode) {
      const pictured = this.pictured(child, source, world, look);
      if (pictured) {
        return { ...pictured, mode: triangleMode, material };
      }
    }
    // The assembly's colour is the colour of the whole part, so what the part paints its vertices with goes.
    const kept = Object.fromEntries(
      Object.entries(source.attributes).filter(
        ([name]) => !isPainted || !/^(?:COLOR_|_TAU_|TEXCOORD_|TANGENT)/.test(name),
      ),
    );
    const compressed = source.extensions?.['KHR_draco_mesh_compression'];
    if (isObject(compressed)) {
      this.used.add('KHR_draco_mesh_compression');
      this.required.add('KHR_draco_mesh_compression');
    }
    return {
      attributes: this.accessors(child, kept),
      ...(source.indices === undefined ? {} : { indices: this.accessor(child, source.indices) }),
      ...(source.mode === undefined ? {} : { mode: source.mode }),
      ...(material === undefined ? {} : { material }),
      ...(source.targets ? { targets: source.targets.map((target) => this.accessors(child, target)) } : {}),
      ...(isObject(compressed)
        ? {
            extensions: {
              KHR_draco_mesh_compression: {
                ...compressed,
                bufferView: this.bufferView(child, Number(compressed['bufferView'])),
              },
            },
          }
        : {}),
    };
  }

  private accessors(child: Child, attributes: Readonly<Record<string, number>>): Record<string, number> {
    return Object.fromEntries(Object.entries(attributes).map(([name, index]) => [name, this.accessor(child, index)]));
  }

  private accessor(child: Child, index: number): number {
    return this.once(child, 'accessor', index, () => {
      const { bufferView, sparse, ...rest } = child.json.accessors![index]!;
      return (
        this.json.accessors.push({
          ...rest,
          ...(bufferView === undefined ? {} : { bufferView: this.bufferView(child, bufferView) }),
          ...(sparse
            ? {
                sparse: {
                  ...sparse,
                  indices: { ...sparse.indices, bufferView: this.bufferView(child, sparse.indices.bufferView) },
                  values: { ...sparse.values, bufferView: this.bufferView(child, sparse.values.bufferView) },
                },
              }
            : {}),
        }) - 1
      );
    });
  }

  private bufferView(child: Child, index: number): number {
    return this.once(child, 'bufferView', index, () => {
      const { byteOffset = 0, byteLength, byteStride, target } = child.json.bufferViews![index]!;
      return this.append(child.binary.subarray(byteOffset, byteOffset + byteLength), {
        ...(byteStride === undefined ? {} : { byteStride }),
        ...(target === undefined ? {} : { target }),
      });
    });
  }

  private append(bytes: Uint8Array<ArrayBuffer>, view: Partial<GLTF.IBufferView> = {}): number {
    const byteOffset = this.byteLength;
    this.chunks.push(bytes);
    // Eight, so that every number type is where it may be.
    this.byteLength += Math.ceil(bytes.byteLength / 8) * 8;
    return this.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength, ...view }) - 1;
  }

  private material(child: Child, index: number | undefined): number | undefined {
    if (index === undefined) {
      return undefined;
    }
    return this.once(child, 'material', index, () => {
      const rename = (value: unknown, key: string): unknown => {
        if (Array.isArray(value)) {
          return value.map((item) => rename(item, ''));
        }
        if (!isObject(value)) {
          return value;
        }
        const copy = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, rename(item, name)]));
        return key.endsWith('Texture') && typeof copy['index'] === 'number'
          ? { ...copy, index: this.texture(child, copy['index']) }
          : copy;
      };
      const copied = rename(child.json.materials![index], '') as GLTF.IMaterial;
      this.useExtensions(child, copied);
      // Parts of one colour from several files share a material.
      return this.share('material', JSON.stringify(copied), () => this.json.materials.push(copied) - 1);
    });
  }

  private useExtensions(child: Child, value: unknown): void {
    const text = JSON.stringify(value);
    for (const name of child.json.extensionsUsed ?? []) {
      if (text.includes(`"${name}"`)) {
        this.used.add(name);
        if (child.json.extensionsRequired?.includes(name) === true) {
          this.required.add(name);
        }
      }
    }
  }

  private texture(child: Child, index: number): number {
    return this.once(child, 'texture', index, () => {
      const { source, sampler, extensions, ...rest } = child.json.textures![index]!;
      const copied: GLTF.ITexture = { ...rest };
      if (source !== undefined) {
        copied.source = this.image(child, source);
      }
      if (sampler !== undefined) {
        copied.sampler = this.json.samplers.push({ ...child.json.samplers![sampler]! }) - 1;
      }
      if (extensions) {
        copied.extensions = Object.fromEntries(
          Object.entries(extensions).map(([name, value]) => [
            name,
            isObject(value) && typeof value['source'] === 'number'
              ? { ...value, source: this.image(child, value['source']) }
              : value,
          ]),
        );
        this.useExtensions(child, copied);
      }
      return this.json.textures.push(copied) - 1;
    });
  }

  private image(child: Child, index: number): number {
    return this.once(child, 'image', index, () => {
      const { bufferView, ...rest } = child.json.images![index]!;
      const view = bufferView === undefined ? {} : { bufferView: this.bufferView(child, bufferView) };
      return this.json.images.push({ ...rest, ...view }) - 1;
    });
  }

  private share(kind: string, key: string, make: () => number): number {
    const name = `${kind}/${key}`;
    const known = this.shared.get(name);
    if (known !== undefined) {
      return known;
    }
    const place = make();
    this.shared.set(name, place);
    return place;
  }

  private paint({ color, metalness, roughness, picture }: Look, doubleSided: boolean): number {
    const texture = picture && this.#input.pictures.has(picture.path) ? this.picture(picture.path) : undefined;
    const material: GLTF.IMaterial = {
      pbrMetallicRoughness: {
        baseColorFactor: [...color],
        metallicFactor: metalness,
        roughnessFactor: roughness,
        ...(texture === undefined ? {} : { baseColorTexture: { index: texture } }),
      },
      doubleSided,
      ...(color[3] < 1 ? { alphaMode: 'BLEND' } : {}),
    };
    return this.share('material', JSON.stringify(material), () => this.json.materials.push(material) - 1);
  }

  private picture(path: string): number {
    return this.share('picture', path, () => {
      const { bytes, mimeType } = this.#input.pictures.get(path)!;
      const source = this.json.images.push({ mimeType, bufferView: this.append(bytes) }) - 1;
      const repeat = 10_497;
      const sampler = this.json.samplers.push({ wrapS: repeat, wrapT: repeat }) - 1;
      return this.json.textures.push({ source, sampler }) - 1;
    });
  }

  /** The same triangles, each with its corners to itself and with their place in the picture. */
  // oxlint-disable-next-line max-params -- What is copied, and where it goes, are different on every call.
  private pictured(
    child: Child,
    source: GLTF.IMeshPrimitive,
    world: Matrix,
    { picture }: Look,
  ): Pick<GLTF.IMeshPrimitive, 'attributes'> | undefined {
    const positions = numbersIn(child, source.attributes['POSITION']);
    if (!positions || !picture) {
      return undefined;
    }
    const normals = numbersIn(child, source.attributes['NORMAL']);
    const indices = source.indices === undefined ? undefined : numbersIn(child, source.indices);
    const count = indices?.length ?? positions.length / 3;
    const cornerPositions = new Float32Array(count * 3);
    const cornerNormals = new Float32Array(count * 3);
    const places = new Float32Array(count * 2);
    const [a, b, c, d] = picture.placement;
    const [low, high] = [
      [Infinity, Infinity, Infinity],
      [-Infinity, -Infinity, -Infinity],
    ];
    for (let corner = 0; corner + 2 < count; corner += 3) {
      const triangle = [0, 1, 2].map((offset) => {
        const vertex = indices ? indices[corner + offset]! : corner + offset;
        const local: Vector = [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!];
        // The part's own space, in millimetres with Z up.
        const [x, y, z] = applyToPoint(world, local);
        const point: Vector = [x * 1000, -z * 1000, y * 1000];
        return { vertex, local, point };
      });
      const [first, second, third] = triangle.map(({ point }) => point) as [Vector, Vector, Vector];
      const u = [second[0] - first[0], second[1] - first[1], second[2] - first[2]] as const;
      const v = [third[0] - first[0], third[1] - first[1], third[2] - first[2]] as const;
      const normal: Vector = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(...normal) || 1;
      for (const [offset, { vertex, local, point }] of triangle.entries()) {
        const at = corner + offset;
        for (let axis = 0; axis < 3; axis++) {
          cornerPositions[at * 3 + axis] = local[axis]!;
          low[axis] = Math.min(low[axis]!, cornerPositions[at * 3 + axis]!);
          high[axis] = Math.max(high[axis]!, cornerPositions[at * 3 + axis]!);
          const flat = [normal[0], normal[2], -normal[1]][axis]! / size;
          cornerNormals[at * 3 + axis] = normals ? normals[vertex * 3 + axis]! : flat;
        }
        const [s, t] = onSide(point, normal);
        // USD counts a picture from its bottom, glTF from its top.
        places[at * 2] = s * a + t * b;
        places[at * 2 + 1] = 1 - (s * c + t * d);
      }
    }
    const add = (
      values: Float32Array<ArrayBuffer>,
      type: 'VEC2' | 'VEC3',
      bounds: Partial<GLTF.IAccessor> = {},
    ): number =>
      this.json.accessors.push({
        bufferView: this.append(new Uint8Array(values.buffer), { target: 34_962 }),
        componentType: 5126,
        count,
        type,
        ...bounds,
      }) - 1;
    return {
      attributes: {
        POSITION: add(cornerPositions, 'VEC3', { min: low, max: high }),
        NORMAL: add(cornerNormals, 'VEC3'),
        TEXCOORD_0: add(places, 'VEC2'),
      },
    };
  }

  private finish(): Uint8Array<ArrayBuffer> {
    const json = {
      ...Object.fromEntries(Object.entries(this.json).filter(([, value]) => !Array.isArray(value) || value.length > 0)),
      ...(this.byteLength === 0 ? {} : { buffers: [{ byteLength: this.byteLength }] }),
      ...(this.used.size === 0 ? {} : { extensionsUsed: [...this.used] }),
      ...(this.required.size === 0 ? {} : { extensionsRequired: [...this.required] }),
    };
    const text = new TextEncoder().encode(JSON.stringify(json));
    const jsonLength = Math.ceil(text.byteLength / 4) * 4;
    const hasBinary = this.byteLength > 0;
    const glb = new Uint8Array(20 + jsonLength + (hasBinary ? 8 + this.byteLength : 0));
    const view = new DataView(glb.buffer);
    view.setUint32(0, 0x46_54_6c_67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, glb.byteLength, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e_4f_53_4a, true);
    glb.fill(0x20, 20, 20 + jsonLength);
    glb.set(text, 20);
    if (hasBinary) {
      const start = 20 + jsonLength;
      view.setUint32(start, this.byteLength, true);
      view.setUint32(start + 4, 0x00_4e_49_42, true);
      for (const [index, chunk] of this.chunks.entries()) {
        glb.set(chunk, start + 8 + this.json.bufferViews[index]!.byteOffset!);
      }
    }
    return glb;
  }
}

/** The numbers of an accessor, or `undefined` for one that is not plain numbers. */
const numbersIn = (child: Child, index: number | undefined): Float64Array | undefined => {
  const accessor = child.json.accessors?.[index ?? -1];
  const view = child.json.bufferViews?.[accessor?.bufferView ?? -1];
  if (!accessor || !view || accessor.sparse !== undefined || accessor.normalized === true) {
    return undefined;
  }
  const sizes: Readonly<Record<number, number>> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
  const size = sizes[accessor.componentType];
  if (size === undefined) {
    return undefined;
  }
  const width = accessor.type === 'VEC3' ? 3 : 1;
  const stride = view.byteStride ?? size * width;
  const data = new DataView(
    child.binary.buffer,
    child.binary.byteOffset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
  );
  const values = new Float64Array(accessor.count * width);
  for (let item = 0; item < accessor.count; item++) {
    for (let part = 0; part < width; part++) {
      const at = item * stride + part * size;
      values[item * width + part] =
        accessor.componentType === 5126
          ? data.getFloat32(at, true)
          : size === 4
            ? data.getUint32(at, true)
            : size === 2
              ? data.getUint16(at, true)
              : data.getUint8(at);
    }
  }
  return values;
};

/**
 * Write the GLB of an assembly.
 *
 * @param input - The meshes, and where they stand.
 * @returns The GLB, Y up and in metres.
 */
export const writeAssembly = (input: AssemblyInput): Uint8Array<ArrayBuffer> => new AssemblyWriter(input).write();
