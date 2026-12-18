/**
 * Hardware bench kit (W20): reads face table version 1 (`tau.face-table/1`) into the in-memory form the bench's packer
 * takes, and builds H2's face hierarchy. Bench code only.
 *
 * The contract is `@taucad/brep-table-core`'s: `readFaceTable` checks the container, the header, the word directory
 * and the records (V1 to V15) and hands back typed views; this module only copies those views into the packer's form
 * (`f32` values exactly as the GPU sees them) and refuses what the bench's programs cannot draw (kinds 8 to 10, curve
 * type 3, posed or hidden instances, over 65,536 faces).
 *
 * Version 1 ships no hierarchy (§ 5.10; G2 ruling 16, O4): each part's is built on load by the core's
 * `buildFaceHierarchy` from the part's `faceBoxes`, in the layout the bench's WGSL reads (`min`, `skip`, `max`,
 * `(count << 24) | first`).
 */

// oxlint-disable no-bitwise -- Word layouts, flags and node leaves are bit fields.

import { buildFaceHierarchy, curveType, faceFlag, faceKind, none, readFaceTable } from '@taucad/brep-table-core';
import type { FaceTable, SectionName } from '@taucad/brep-table-core';
import type {
  BezierPatch,
  DecodedFace,
  DecodedPart,
  DecodedTable,
  EdgeRecord,
  Frame,
  HierarchyNode,
  SurfaceRecord,
  TrimCurve,
  TrimLoop,
  Vector3,
} from '#bench/brep-gh/brep-gh-table.browser.test.js';

/** Words a record (§ 5). */
const recordWords = {
  face: 16,
  faceBox: 6,
  loop: 4,
  curve: 8,
  edge: 4,
  instance: 16,
  material: 8,
} as const;

/** Tau's host default grey for a material without the `authored` flag (§ 7.2). */
export const hostDefaultGrey = 0.7;

/**
 * One part's face hierarchy (H2), built by the core from its face boxes and unpacked into the bench's node form.
 *
 * @param table - The table.
 * @param part - The part index.
 * @returns The nodes and the face ordinals in leaf order.
 */
export const partHierarchy = (table: FaceTable, part: number): { nodes: HierarchyNode[]; references: number[] } => {
  const { nodes, refs } = buildFaceHierarchy(table, part);
  const floats = new Float32Array(nodes.buffer, nodes.byteOffset, nodes.length);
  const unpacked: HierarchyNode[] = [];
  for (let at = 0; at < nodes.length; at += 8) {
    unpacked.push({
      min: [floats[at]!, floats[at + 1]!, floats[at + 2]!],
      skip: nodes[at + 3]!,
      max: [floats[at + 4]!, floats[at + 5]!, floats[at + 6]!],
      count: nodes[at + 7]! >>> 24,
      first: nodes[at + 7]! & 0xff_ff_ff,
    });
  }
  return { nodes: unpacked, references: [...refs] };
};

/**
 * Decode a version 1 face table into the bench's in-memory form, reading `f32` values exactly as the GPU sees them.
 *
 * @param bytes - The table bytes (`TFT1`).
 * @returns The table and the problems found (empty when the bench can draw it).
 */
// oxlint-disable-next-line max-lines-per-function, max-statements, complexity -- One pass over the record layout, in format order.
export const decodeTable = (bytes: Uint8Array<ArrayBuffer>): { table: DecodedTable; problems: string[] } => {
  const empty: DecodedTable = {
    header: { bounds: [0, 0, 0, 0, 0, 0] },
    parts: [],
    palette: [],
  };
  const read = readFaceTable(bytes);
  if (!read.ok) {
    return {
      table: empty,
      problems: read.issues.map((issue) => `${issue.code}: ${issue.message}`),
    };
  }
  const faceTable = read.value;
  const { header } = faceTable;
  const problems: string[] = [];
  const sectionOf = (name: SectionName, part: number): { u32: Uint32Array; f32: Float32Array } => ({
    u32: faceTable.words(part, name),
    f32: faceTable.floats(part, name),
  });

  // The bench draws one visible, identity, non-operand instance a part, in part order (its fixtures have no poses).
  const instances = sectionOf('instances', -1);
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  if (header.instances.length !== header.parts.length) {
    problems.push('the bench host draws one instance a part');
  }
  for (let instance = 0; instance < header.instances.length; instance += 1) {
    const base = instance * recordWords.instance;
    const transform = [...instances.f32.subarray(base + 4, base + 16)];
    if (
      instances.u32[base] !== instance ||
      (instances.u32[base + 1]! & 3) !== 0 ||
      transform.some((value, component) => value !== identity[component])
    ) {
      problems.push(`instance ${instance}: the bench host draws identity, visible, non-operand instances only`);
    }
  }
  const materials = sectionOf('materials', -1);
  const palette: number[] = [];
  for (let material = 0; material * recordWords.material < materials.u32.length; material += 1) {
    const base = material * recordWords.material;
    const authored = (materials.u32[base + 6]! & 1) === 1;
    for (let channel = 0; channel < 3; channel += 1) {
      palette.push(authored ? materials.f32[base + channel]! : hostDefaultGrey);
    }
  }

  const parts: DecodedPart[] = header.parts.map((meta, partIndex) => {
    const faceSection = sectionOf('faces', partIndex);
    const surfaces = sectionOf('surfaces', partIndex);
    const loops = sectionOf('loops', partIndex).u32;
    const curves = sectionOf('curves', partIndex);
    const poles = sectionOf('trimPoles', partIndex).f32;
    const sf = surfaces.f32;
    const su = surfaces.u32;
    const faces: DecodedFace[] = [];
    for (let face = 0; face < meta.counts.faces; face += 1) {
      const base = face * recordWords.face;
      const kind = faceSection.u32[base]!;
      const offset = faceSection.u32[base + 1]!;
      const flags = faceSection.u32[base + 4]!;
      const read3 = (at: number): Vector3 => [sf[at]!, sf[at + 1]!, sf[at + 2]!];
      const frame: Frame = {
        origin: read3(offset),
        x: read3(offset + 3),
        y: read3(offset + 6),
        z: read3(offset + 9),
      };
      let surface: SurfaceRecord;
      switch (kind) {
        case faceKind.plane: {
          surface = { kind: 'plane', frame };
          break;
        }
        case faceKind.cylinder: {
          surface = { kind: 'cylinder', frame, radius: sf[offset + 12]! };
          break;
        }
        case faceKind.cone: {
          surface = {
            kind: 'cone',
            frame,
            radius: sf[offset + 12]!,
            semiAngle: sf[offset + 13]!,
          };
          break;
        }
        case faceKind.sphere: {
          surface = { kind: 'sphere', frame, radius: sf[offset + 12]! };
          break;
        }
        case faceKind.torus: {
          surface = {
            kind: 'torus',
            frame,
            major: sf[offset + 12]!,
            minor: sf[offset + 13]!,
          };
          break;
        }
        case faceKind.bezierSet: {
          const degreeU = su[offset + 12]!;
          const degreeV = su[offset + 13]!;
          const rational = (su[offset + 14]! & 1) === 1;
          const count = su[offset + 15]!;
          const patches: BezierPatch[] = [];
          let cursor = offset + 16;
          for (let patch = 0; patch < count; patch += 1) {
            const box: [number, number, number, number] = [
              sf[cursor]!,
              sf[cursor + 1]!,
              sf[cursor + 2]!,
              sf[cursor + 3]!,
            ];
            cursor += 4;
            // Version 1 stores poles u fastest; the packer's in-memory order is v fastest.
            const controlPoints: number[] = Array.from({ length: (degreeU + 1) * (degreeV + 1) * 4 }, () => 0);
            for (let j = 0; j <= degreeV; j += 1) {
              for (let i = 0; i <= degreeU; i += 1) {
                const source = cursor + (i + j * (degreeU + 1)) * 4;
                const target = (i * (degreeV + 1) + j) * 4;
                for (let component = 0; component < 4; component += 1) {
                  controlPoints[target + component] = sf[source + component]!;
                }
              }
            }
            cursor += (degreeU + 1) * (degreeV + 1) * 4;
            patches.push({ box, controlPoints });
          }
          surface = {
            kind: 'bezierSet',
            frame,
            degreeU,
            degreeV,
            rational,
            patches,
          };
          break;
        }
        default: {
          problems.push(`part ${partIndex} face ${face}: kind ${kind} has no bench program`);
          surface = { kind: 'plane', frame };
        }
      }
      if ((flags & faceFlag.vray) !== 0) {
        problems.push(`part ${partIndex} face ${face}: a vray face (curve type 3) has no bench program`);
      }
      const trimLoops: TrimLoop[] = [];
      const firstLoop = faceSection.u32[base + 2]!;
      const loopCount = faceSection.u32[base + 3]!;
      for (let loop = firstLoop; loop < firstLoop + loopCount; loop += 1) {
        const firstCurve = loops[loop * recordWords.loop]!;
        const curveCount = loops[loop * recordWords.loop + 1]!;
        const trimCurves: TrimCurve[] = [];
        for (let curve = firstCurve; curve < firstCurve + curveCount; curve += 1) {
          const at = curve * recordWords.curve;
          const head = curves.u32[at]!;
          const type = head & 0xff;
          const word = (k: number): number => curves.f32[at + k]!;
          switch (type) {
            case curveType.line: {
              trimCurves.push({ type: 'line', a: [word(1), word(2)], b: [word(3), word(4)] });
              break;
            }
            case curveType.arc: {
              trimCurves.push({
                type: 'arc',
                centre: [word(1), word(2)],
                radius: word(3),
                start: word(4),
                sweep: word(5),
              });
              break;
            }
            case curveType.bezier: {
              const degree = (head >>> 8) & 0xf;
              const first = curves.u32[at + 1]!;
              trimCurves.push({
                type: 'bezier',
                degree,
                controlPoints: [...poles.subarray(first * 3, (first + degree + 1) * 3)],
              });
              break;
            }
            default: {
              problems.push(`part ${partIndex} face ${face}: curve type ${type} has no bench program`);
            }
          }
        }
        trimLoops.push({
          outer: (loops[loop * recordWords.loop + 2]! & 1) === 1,
          curves: trimCurves,
        });
      }
      faces.push({
        kind,
        flags,
        ordinal: faceSection.u32[base + 5]!,
        colour: faceSection.u32[base + 6]!,
        box: [
          faceSection.f32[base + 7]!,
          faceSection.f32[base + 8]!,
          faceSection.f32[base + 9]!,
          faceSection.f32[base + 10]!,
        ],
        surface,
        loops: trimLoops,
      });
      if (faces.at(-1)!.ordinal !== face) {
        problems.push(`part ${partIndex} face ${face}: ordinal ${faces.at(-1)!.ordinal} out of order`);
      }
    }
    const edges: EdgeRecord[] = [];
    if (faceTable.linesBlock) {
      const edgeWords = sectionOf('edges', partIndex).u32;
      const points = sectionOf('edgePoints', partIndex).f32;
      for (let edge = 0; edge < meta.counts.edges; edge += 1) {
        const faceA = edgeWords[edge * recordWords.edge]!;
        const first = edgeWords[edge * recordWords.edge + 2]!;
        const count = edgeWords[edge * recordWords.edge + 3]!;
        if (faceA !== none || count > 0) {
          edges.push({
            ordinal: edge,
            points: [...points.subarray(first * 3, (first + count) * 3)],
          });
        }
      }
    }
    const boxes = sectionOf('faceBoxes', partIndex).f32;
    const faceBoxes = faces.map((_, face) => [...boxes.subarray(face * 6, face * 6 + 6)]);
    return {
      name: meta.name,
      faces,
      edges,
      ...partHierarchy(faceTable, partIndex),
      faceBoxes,
    };
  });
  if (parts.reduce((sum, part) => sum + part.faces.length, 0) > 65_536) {
    problems.push('over 65,536 faces: the bench packs a face ordinal into 16 bits');
  }
  return {
    table: { header: { bounds: [...header.bounds] }, parts, palette },
    problems,
  };
};
