/**
 * Replicad `brep` view: the build's face table (`tau.face-table/1`, kind `brep-table`, capability `table`).
 *
 * Each model shape is one part. Its `TFN2` part buffer comes from the fork's native extractor in one WASM call
 * (`extractFaceTableV1Bytes`), `@taucad/occt-core` decodes it, and `@taucad/brep-table-core` writes the table, strict.
 * No native object outlives the call. A face the extractor could not write (`faceInfo` names a fatal cause) refuses
 * the view with `BREP_FACE_UNSUPPORTED` before any table is written, naming the first such face (I7, PA-1 question 5);
 * a buffer the decoder or a table the writer refuses becomes `BREP_TABLE_INVALID` with the first code (PA-1 § 6). The
 * mesh view is untouched either way.
 *
 * With compute reuse on, each decoded part is kept in the mesh memo beside that occurrence's meshes, keyed by its
 * placement, orientation, tolerances and material index, so a second request for an unchanged part extracts nothing.
 *
 * This module is loaded only when the `brep` view is requested: a mesh view never pays for it (I8).
 *
 * @internal
 */
import { mechanismReference, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTablePartInput, MaterialInput } from '@taucad/brep-table-core';
import { decodeTfn2Part } from '@taucad/occt-core';
import type { Tfn2FailureCause, Tfn2FatalFace, Tfn2Part } from '@taucad/occt-core';
import { cadMaterialDefaults } from '@taucad/runtime/types';
import type { KernelIssue } from '@taucad/runtime/types';
import {
  formatComponentId,
  formatNamedComponentId,
  formatNodeSelector,
  resolveShapeName,
  srgbHexToLinearTuple,
  uniqueComponentId,
  uniqueShapeName,
} from '@taucad/geometry-core';
import { extractFaceTableV1Bytes } from 'replicad/shape-functions';
import type { ParametricTable } from '#parametric/assemble.js';
import type { NamedInputShape } from '#utils/render-output.js';
import type { ReplicadMeshMemo } from '#utils/mesh-memo.js';
import { convertMechanism } from '#utils/replicad-to-gltf.js';

/** The extractor that writes the table, as the table's `build` names it. */
const extractor = { name: 'ReplicadFaceTableExtractor', version: 'TFN2/3' } as const;

/** `GeomAbs_SurfaceType`, the kernel's surface class in `faceInfo` bits 16 to 31. */
const surfaceClasses = [
  'plane',
  'cylinder',
  'cone',
  'sphere',
  'torus',
  'Bézier surface',
  'B-spline surface',
  'surface of revolution',
  'surface of extrusion',
  'offset surface',
  'other surface',
] as const;

/** A table, or the one issue that refuses the view. */
export type FaceTableView =
  | Readonly<{ ok: true; mechanismIssues: KernelIssue[] } & ParametricTable>
  | Readonly<{ ok: false; issue: KernelIssue }>;

/** What the `brep` view reads. */
export type FaceTableViewInput = Readonly<{
  /** The handle's model shapes (no drawings), named as the mesh view names them before packing. */
  shapes: readonly NamedInputShape[];
  /** Edge polyline deflection: linear in mm, angular in degrees (the mesh view's resolved tessellation). */
  tolerance: Readonly<{ linearTolerance: number; angularTolerance: number }>;
  /** The kernel's version, written into the table's `build`. */
  kernelVersion: string;
  /** The entry module's `mechanism` export value. One that cannot be used is left out of the table, with its issues. */
  mechanism?: unknown;
  /** The mesh memo, with compute reuse on; without it every part is extracted. */
  meshMemo?: ReplicadMeshMemo;
}>;

/**
 * The kernel's name for a surface class.
 * @param surfaceClass - `GeomAbs_SurfaceType`.
 * @returns The class's name.
 */
const surfaceClassName = (surfaceClass: number): string =>
  surfaceClasses[surfaceClass] ?? `surface class ${surfaceClass}`;

/** What each fatal cause means for the face, as the refusal's message states it. */
const failureCauses: Readonly<Record<Tfn2FailureCause, string>> = {
  'no-record': 'has no face table record',
  'trim-dropped': 'has an incomplete trim loop',
  'wire-dropped': 'has lost a trim loop',
};

/**
 * The refusal of a face the extractor could not write.
 * @param part - The part index.
 * @param name - The part's name.
 * @param fatal - The first fatal face of the part.
 * @returns A `BREP_FACE_UNSUPPORTED` issue naming the face and its surface class.
 */
const faceUnsupported = (part: number, name: string, fatal: Tfn2FatalFace): KernelIssue => ({
  message: `Face ${fatal.face} (${surfaceClassName(fatal.surfaceClass)}) of '${name}' ${failureCauses[fatal.cause]} (${fatal.cause}); the BRep view is unavailable for this model.`,
  code: 'BREP_FACE_UNSUPPORTED',
  type: 'kernel',
  severity: 'error',
  details: {
    producer: 'replicad',
    part,
    face: fatal.face,
    cause: fatal.cause,
    surfaceClass: fatal.surfaceClass,
  },
});

/**
 * The refusal of a buffer or table that fails a rule.
 * @param first - The first issue, with its code.
 * @param first.code - The issue code.
 * @param first.message - The issue message.
 * @param part - The part index, when the decoder refused one part.
 * @returns A `BREP_TABLE_INVALID` issue with the first code as its detail.
 */
const tableInvalid = (first: Readonly<{ code: string; message: string }>, part?: number): KernelIssue => ({
  message: `The BRep table is invalid: ${first.code} ${first.message}`,
  code: 'BREP_TABLE_INVALID',
  type: 'kernel',
  severity: 'error',
  details: { producer: 'replicad', detail: first.code, ...(part === undefined ? {} : { part }) },
});

/**
 * The opacity glTF gives an authored material: its alpha counts only when the material blends or masks.
 * @param material - The authored material.
 * @returns 1 when opaque, the alpha when blended, and 1 or 0 either side of the cutoff when masked.
 */
const opacityOf = ({
  alphaMode,
  alphaCutoff = 0.5,
  pbrMetallicRoughness,
}: NonNullable<NamedInputShape['material']>): number => {
  const alpha = pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1;
  if (alphaMode === 'BLEND') {
    return alpha;
  }
  return alphaMode === 'MASK' && alpha < alphaCutoff ? 0 : 1;
};

/**
 * The table material of one shape, as the mesh view would colour it.
 * @param shape - The shape's config.
 * @returns The material.
 */
const materialOf = (shape: NamedInputShape): MaterialInput => {
  if (shape.material) {
    // The glTF defaults for an authored material's absent factors.
    const pbr = shape.material.pbrMetallicRoughness ?? {};
    const [red = 1, green = 1, blue = 1] = pbr.baseColorFactor ?? [];
    return {
      authored: true,
      colour: [red, green, blue],
      opacity: opacityOf(shape.material),
      roughness: pbr.roughnessFactor ?? 1,
      metallic: pbr.metallicFactor ?? 1,
    };
  }
  const roughness = shape.roughness ?? cadMaterialDefaults.roughnessFactor;
  const metallic = shape.metalness ?? cadMaterialDefaults.metalnessFactor;
  if (shape.color) {
    const [red, green, blue, alpha] = srgbHexToLinearTuple(shape.color, shape.opacity ?? 1);
    return { authored: true, colour: [red, green, blue], opacity: alpha, roughness, metallic };
  }
  const [red, green, blue] = cadMaterialDefaults.baseColorFactor;
  return { authored: false, colour: [red, green, blue], opacity: shape.opacity ?? 1, roughness, metallic };
};

/**
 * Bytes a decoded part keeps, for the memo's byte cap.
 * @param decoded - The decoded part.
 * @returns Its typed arrays' bytes.
 */
const decodedBytes = (decoded: Tfn2Part): number => {
  const { sections, shadows, parameterMaps } = decoded.part;
  let total = decoded.faceInfo.byteLength + (parameterMaps?.byteLength ?? 0);
  for (const words of Object.values(sections)) {
    total += words.byteLength;
  }
  for (const words of Object.values(shadows ?? {})) {
    total += ArrayBuffer.isView(words) ? words.byteLength : 0;
  }
  return total;
};

/**
 * Extract and decode one part, or take it from the memo.
 * @param part - The part to extract.
 * @param part.shape - The shape's config.
 * @param part.material - The part's material index, written into each face record.
 * @param part.tolerance - Edge deflection, linear in mm and angular in radians.
 * @param meshMemo - The memo, if any.
 * @returns The decoded part, or the decoder's issues.
 */
const decodedPart = (
  {
    shape,
    material,
    tolerance,
  }: Readonly<{
    shape: NamedInputShape;
    material: number;
    tolerance: Readonly<{ linear: number; angular: number }>;
  }>,
  meshMemo: ReplicadMeshMemo | undefined,
): ReturnType<typeof decodeTfn2Part> => {
  const meshable = shape.shape as Parameters<typeof extractFaceTableV1Bytes>[0];
  const info = meshMemo?.readOccurrence(shape.shape as Parameters<ReplicadMeshMemo['readOccurrence']>[0]);
  const key = info
    ? `table|${info.orientation}|${info.locationMatrix.join(',')}|${tolerance.linear}|${tolerance.angular}|${material}`
    : '';
  const kept = info ? meshMemo?.lookupTable(info, key) : undefined;
  if (kept) {
    return { ok: true, value: kept, issues: [] };
  }
  const bytes = extractFaceTableV1Bytes(meshable, {
    tolerance: tolerance.linear,
    angularTolerance: tolerance.angular,
    material,
  });
  // The host fields are the part's own and set below; the memo keeps the kernel's words only.
  const decoded = decodeTfn2Part(new Uint8Array(bytes), { name: '', componentId: '', selector: '' });
  if (decoded.ok && info) {
    meshMemo?.storeTable(info, key, { part: decoded.value, bytes: decodedBytes(decoded.value) });
  }
  return decoded;
};

/**
 * Write the face table of a handle's model shapes.
 *
 * Component ids and selectors are the mesh view's (one node a shape, in shape order), so a pick on the table names
 * the same component as a pick on the mesh. Face ordinals are the extractor's, equal to the mesh view's face order.
 *
 * @param input - The shapes, tolerances, kernel and memo.
 * @returns The table, or the issue that refuses the view.
 */
export function renderFaceTable(input: FaceTableViewInput): FaceTableView {
  const { shapes, kernelVersion, meshMemo } = input;
  const tolerance = {
    linear: input.tolerance.linearTolerance,
    angular: input.tolerance.angularTolerance * (Math.PI / 180),
  };
  const usedNames = new Map<string, number>();
  const usedIds = new Map<string, number>();
  const parts: FaceTablePartInput[] = [];
  const materials: MaterialInput[] = [];
  for (const [index, shape] of shapes.entries()) {
    const decoded = decodedPart({ shape, material: index, tolerance }, meshMemo);
    if (!decoded.ok) {
      return { ok: false, issue: tableInvalid(decoded.issues[0], index) };
    }
    // The mesh view's node naming (`convertReplicadGeometriesToGltf`): node index, generated name, unique id.
    const name = uniqueShapeName(resolveShapeName({ index, name: shape.name, source: 'generated' }), usedNames);
    const [fatal] = decoded.value.fatalFaces;
    if (fatal) {
      return { ok: false, issue: faceUnsupported(index, name, fatal) };
    }
    const componentId = uniqueComponentId(formatNamedComponentId(name, index) ?? formatComponentId(index), usedIds);
    parts.push({ ...decoded.value.part, name, componentId, selector: formatNodeSelector(index) });
    materials.push(materialOf(shape));
  }

  let mechanismIssues: KernelIssue[] = [];
  const mechanism =
    input.mechanism === undefined
      ? undefined
      : convertMechanism({
          value: input.mechanism,
          componentIds: new Map(parts.map(({ name, componentId }) => [name, componentId])),
          transformOptions: { coordinateSystem: 'z-up', unit: { length: 'millimeter' } },
          onIssues(issues) {
            mechanismIssues = issues;
          },
        });

  const written = writeFaceTable({
    build: {
      kernel: 'replicad',
      kernelVersion,
      extractor: extractor.name,
      extractorVersion: extractor.version,
    },
    parts,
    instances: parts.map((_, part) => ({ part, transform: identityTransform })),
    materials,
    edgeTolerance: tolerance,
    ...(mechanism === undefined ? {} : { mechanism: mechanismReference(mechanism) }),
  });
  return written.ok
    ? {
        ok: true,
        content: written.value,
        shadows: parts.flatMap(({ shadows }) => (shadows ? [shadows] : [])),
        parameterMaps: parts.map(({ parameterMaps }) => parameterMaps),
        mechanismIssues,
      }
    : { ok: false, issue: tableInvalid(written.issues[0]) };
}

/** Each part is in the model's frame: the extractor writes located faces. */
const identityTransform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] as const;
