/**
 * A GLB's shape, in two parts the qualification suite compares across hosts:
 * - `topology`: each `TAU_cad_topology` component's id, kind and its face and edge counts. It has to match exactly.
 * - `geometry`: the scene's bounding box and the triangle meshes' total area and volume, with node transforms
 *   applied. It has to match within a tolerance.
 *
 * Byte parity holds within a host. Across CPU architectures it does not, because a model's transcendental `Math` calls
 * (`sin`, `cos`, `atan`, …) may return different last bits (ECMA-262 § 21.3.2), and those bits reach the geometry
 * kernel. Evidence: Tau Brain `research/cad-kernel-cross-platform-determinism.md`. So the pinned bytes are compared on
 * the host they were captured on, and this shape is compared everywhere else.
 */

/** One topology component: what a Tau viewer selects and exports. */
export type ShapeComponent = {
  readonly id: string;
  readonly kind: string;
  readonly faces: number;
  readonly edges: number;
};

/** A GLB's topology and geometry summary. */
export type GlbShape = {
  readonly topology: readonly ShapeComponent[];
  readonly geometry: {
    /** `[minX, minY, minZ, maxX, maxY, maxZ]` over every triangle vertex, in scene space. */
    readonly bounds: readonly [number, number, number, number, number, number];
    /** Total triangle area in scene space. */
    readonly area: number;
    /** Total signed volume enclosed by the triangles in scene space. */
    readonly volume: number;
  };
};

type Json = Record<string, any>;
type Matrix = readonly number[];

const identity: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major 4×4 product `a · b`, as glTF stores matrices. */
const multiply = (a: Matrix, b: Matrix): Matrix => {
  const out = Array.from({ length: 16 }, () => 0);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += a[k * 4 + row]! * b[column * 4 + k]!;
      }
      out[column * 4 + row] = sum;
    }
  }
  return out;
};

/** A node's local matrix: its `matrix`, or its translation, rotation and scale. */
const localMatrix = (node: Json): Matrix => {
  if (Array.isArray(node['matrix'])) {
    return node['matrix'] as number[];
  }
  const [tx, ty, tz] = (node['translation'] as number[] | undefined) ?? [0, 0, 0];
  const [x, y, z, w] = (node['rotation'] as number[] | undefined) ?? [0, 0, 0, 1];
  const [sx, sy, sz] = (node['scale'] as number[] | undefined) ?? [1, 1, 1];
  return [
    (1 - 2 * (y! * y! + z! * z!)) * sx!,
    2 * (x! * y! + z! * w!) * sx!,
    2 * (x! * z! - y! * w!) * sx!,
    0,
    2 * (x! * y! - z! * w!) * sy!,
    (1 - 2 * (x! * x! + z! * z!)) * sy!,
    2 * (y! * z! + x! * w!) * sy!,
    0,
    2 * (x! * z! + y! * w!) * sz!,
    2 * (y! * z! - x! * w!) * sz!,
    (1 - 2 * (x! * x! + y! * y!)) * sz!,
    0,
    tx!,
    ty!,
    tz!,
    1,
  ];
};

const componentSize: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** An accessor's elements as plain numbers (tightly packed or strided). */
const readAccessor = (json: Json, binary: DataView, index: number): { values: number[]; size: number } => {
  const accessor = json['accessors'][index] as Json;
  const view = json['bufferViews'][accessor['bufferView']] as Json;
  const size = componentSize[accessor['type'] as string]!;
  const type = accessor['componentType'] as number;
  const bytes = type === 5126 || type === 5125 ? 4 : type === 5123 ? 2 : 1;
  const stride = (view['byteStride'] as number | undefined) ?? size * bytes;
  const base =
    ((view['byteOffset'] as number | undefined) ?? 0) + ((accessor['byteOffset'] as number | undefined) ?? 0);
  const values: number[] = [];
  for (let element = 0; element < (accessor['count'] as number); element += 1) {
    for (let component = 0; component < size; component += 1) {
      const offset = base + element * stride + component * bytes;
      values.push(
        type === 5126
          ? binary.getFloat32(offset, true)
          : type === 5125
            ? binary.getUint32(offset, true)
            : type === 5123
              ? binary.getUint16(offset, true)
              : binary.getUint8(offset),
      );
    }
  }
  return { values, size };
};

/**
 * Summarize a GLB's topology and geometry.
 *
 * @param bytes - A binary glTF (`model/gltf-binary`).
 * @returns Its shape: topology components and scene-space geometry.
 */
export const glbShape = (bytes: Uint8Array): GlbShape => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as Json;
  const binaryStart = 20 + jsonLength + 8;
  const binary = new DataView(bytes.buffer, bytes.byteOffset + binaryStart, view.getUint32(20 + jsonLength, true));

  const extension = (json['extensions'] as Json | undefined)?.['TAU_cad_topology'] as Json | undefined;
  let topology: ShapeComponent[] = [];
  if (extension) {
    const topologyView = json['bufferViews'][extension['topologyBufferView']] as Json;
    const start = (topologyView['byteOffset'] as number | undefined) ?? 0;
    const payload = JSON.parse(
      new TextDecoder().decode(
        new Uint8Array(binary.buffer, binary.byteOffset + start, topologyView['byteLength'] as number),
      ),
    ) as { components: Json[] };
    topology = payload.components.map((component) => ({
      id: component['id'] as string,
      kind: component['kind'] as string,
      faces: (component['faceGroups'] as unknown[] | undefined)?.length ?? 0,
      edges: (component['edgeGroups'] as unknown[] | undefined)?.length ?? 0,
    }));
  }

  const bounds: [number, number, number, number, number, number] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  let area = 0;
  let volume = 0;
  const visit = (nodeIndex: number, parent: Matrix): void => {
    const node = json['nodes'][nodeIndex] as Json;
    const world = multiply(parent, localMatrix(node));
    if (node['mesh'] !== undefined) {
      for (const primitive of (json['meshes'][node['mesh']] as Json)['primitives'] as Json[]) {
        if ((primitive['mode'] ?? 4) !== 4) continue;
        const positions = readAccessor(json, binary, primitive['attributes']['POSITION'] as number).values;
        const point = (vertex: number): [number, number, number] => {
          const [x, y, z] = [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!];
          return [
            world[0]! * x + world[4]! * y + world[8]! * z + world[12]!,
            world[1]! * x + world[5]! * y + world[9]! * z + world[13]!,
            world[2]! * x + world[6]! * y + world[10]! * z + world[14]!,
          ];
        };
        const indices =
          primitive['indices'] === undefined
            ? Array.from({ length: positions.length / 3 }, (_, index) => index)
            : readAccessor(json, binary, primitive['indices'] as number).values;
        for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
          const [a, b, c] = [point(indices[triangle]!), point(indices[triangle + 1]!), point(indices[triangle + 2]!)];
          for (const vertex of [a, b, c]) {
            for (let axis = 0; axis < 3; axis += 1) {
              bounds[axis] = Math.min(bounds[axis]!, vertex[axis]!);
              bounds[axis + 3] = Math.max(bounds[axis + 3]!, vertex[axis]!);
            }
          }
          const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
          const cross = [
            ab[1]! * ac[2]! - ab[2]! * ac[1]!,
            ab[2]! * ac[0]! - ab[0]! * ac[2]!,
            ab[0]! * ac[1]! - ab[1]! * ac[0]!,
          ];
          area += Math.sqrt(cross[0]! ** 2 + cross[1]! ** 2 + cross[2]! ** 2) / 2;
          volume +=
            (a[0] * (b[1] * c[2] - b[2] * c[1]) +
              a[1] * (b[2] * c[0] - b[0] * c[2]) +
              a[2] * (b[0] * c[1] - b[1] * c[0])) /
            6;
        }
      }
    }
    for (const child of (node['children'] as number[] | undefined) ?? []) {
      visit(child, world);
    }
  };
  const scene = json['scenes']?.[json['scene'] ?? 0] as Json | undefined;
  for (const root of (scene?.['nodes'] as number[] | undefined) ?? []) {
    visit(root, identity);
  }

  return { topology, geometry: { bounds, area, volume } };
};

/** How far one shape may be from another across hosts. */
export type ShapeTolerance = {
  /** Largest bound difference, as a fraction of the reference bounding-box diagonal. */
  readonly bounds: number;
  /** Largest area or volume difference, as a fraction of the reference value. */
  readonly measure: number;
};

/**
 * Where `actual` departs from `reference`: exact topology, and geometry within `tolerance`.
 *
 * @param actual - The shape this host rendered.
 * @param reference - The pinned shape.
 * @param tolerance - The geometry tolerance.
 * @returns One message per departure; empty when the shapes agree.
 */
export const shapeDepartures = (actual: GlbShape, reference: GlbShape, tolerance: ShapeTolerance): string[] => {
  const departures: string[] = [];
  if (JSON.stringify(actual.topology) !== JSON.stringify(reference.topology)) {
    departures.push(`topology ${JSON.stringify(actual.topology)} ≠ ${JSON.stringify(reference.topology)}`);
  }
  const [x0, y0, z0, x1, y1, z1] = reference.geometry.bounds;
  const diagonal = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  reference.geometry.bounds.forEach((value, index) => {
    const difference = Math.abs(actual.geometry.bounds[index]! - value);
    if (difference > tolerance.bounds * diagonal) {
      departures.push(`bounds[${index}] ${actual.geometry.bounds[index]} vs ${value} (Δ ${difference})`);
    }
  });
  for (const measure of ['area', 'volume'] as const) {
    const value = reference.geometry[measure];
    const difference = Math.abs(actual.geometry[measure] - value);
    if (difference > tolerance.measure * Math.abs(value)) {
      departures.push(`${measure} ${actual.geometry[measure]} vs ${value} (Δ ${difference})`);
    }
  }
  return departures;
};
