/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * The negative corpus (face-table-v1.md § 14: one fixture a code, normative) and the frozen-tier fixtures of G2
 * ruling 4, as generators over the synthetic tables. `corpus.test.ts` regenerates them and compares the bytes with the
 * committed fixtures under `src/fixtures/`.
 */

import { faceFlag, faceKind, none } from '#constants.js';
import { mechanismReference } from '#header.js';
import type { SectionEntry } from '#header.js';
import type { TableIssueCode } from '#issues.js';
import {
  booleansInput,
  booleansTwoTreesInput,
  cubeFaces,
  cubeIdsSkippingFace2,
  cubePart,
  encode,
  headerOf,
  resign,
  rotateZ,
  sphereFaces,
  spherePart,
  squareLoop,
  tableInput,
  withHeader,
  withWord,
} from '#synthetic.test-support.js';
import type { FaceSpec } from '#synthetic.test-support.js';
import { identityTransform } from '#input.js';
import type { InstanceInput, Transform } from '#input.js';
import { bitsOfFloat } from '#words.js';

/** A committed fixture: its name, what it shows, its bytes and the codes it must report (empty when valid). */
export type CorpusEntry = Readonly<{
  name: string;
  description: string;
  bytes: () => Uint8Array<ArrayBuffer>;
  /** The first issue's code; undefined for a valid table. */
  code: TableIssueCode | undefined;
}>;

const cube = (change: (faces: FaceSpec[]) => void): Uint8Array<ArrayBuffer> => {
  const faces = cubeFaces();
  change(faces);
  return encode(tableInput([cubePart(faces)]));
};

const withFace = (faces: FaceSpec[], index: number, patch: Partial<FaceSpec>): void => {
  faces[index] = { ...faces[index]!, ...patch };
};

const plain = (): Uint8Array<ArrayBuffer> => encode(tableInput());

const idsIncomplete = (): Uint8Array<ArrayBuffer> =>
  encode(tableInput([{ ...cubePart(), ids: cubeIdsSkippingFace2() }]));

/** The posed instance: a second cube turned 90° about `z` and moved 30 mm along `x`. */
export const posedTransform: Transform = rotateZ(Math.PI / 2, [30, 0, 0]);

const posed = (transform: Transform): Uint8Array<ArrayBuffer> => {
  const instances: InstanceInput[] = [
    { part: 0, transform: identityTransform },
    { part: 0, transform, name: 'posed' },
  ];
  return encode(tableInput([cubePart()], { instances }));
};

/**
 * A hinge between the two cubes, with what JSON spells another way than JavaScript holds it: a negative zero, keys that
 * look like indices, out of order, a name past ASCII and a rounded number.
 */
const mechanismTable = (): Uint8Array<ArrayBuffer> =>
  encode(
    tableInput([cubePart()], {
      instances: [
        { part: 0, transform: identityTransform, componentId: 'component:base' },
        { part: 0, transform: posedTransform, componentId: 'component:lid' },
      ],
      mechanism: mechanismReference({
        schemaVersion: 1,
        units: { length: 'mm', angle: 'deg' },
        root: 'base',
        links: { base: { components: ['component:base'] }, lid: { components: ['component:lid'] } },
        joints: {
          '2': {
            type: 'revolute',
            name: 'Écart',
            parent: 'base',
            child: 'lid',
            origin: [30, -0, 0.1 + 0.2],
            axis: [0, 0, 1],
          },
        },
      }),
    }),
  );

const sphereWith = (faces: FaceSpec[]): Uint8Array<ArrayBuffer> => encode(tableInput([spherePart(faces)]));

/** The valid fixtures of G2 ruling 4's frozen tier and the boolean control. */
export const positiveCorpus: readonly CorpusEntry[] = [
  {
    name: 'cube',
    description: 'Six trimmed planes with edges',
    bytes: plain,
    code: undefined,
  },
  {
    name: 'posed-instance',
    description: 'Two instances of one cube part; the second turned 90° about z and moved 30 mm along x',
    bytes: () => posed(posedTransform),
    code: undefined,
  },
  {
    name: 'untrimmed-sphere',
    description: 'One untrimmed sphere face: no loops, the parameter box is the face',
    bytes: () => sphereWith(sphereFaces()),
    code: undefined,
  },
  {
    name: 'ids-incomplete',
    description: 'A cube whose mesh view skipped face 2: ids.complete false with faceIds and edgeIds',
    bytes: idsIncomplete,
    code: undefined,
  },
  {
    name: 'booleans-control',
    description: 'A result cube at rest and a display tree cutting a sphere operand from a cube operand',
    bytes: () => encode(booleansInput()),
    code: undefined,
  },
  {
    name: 'booleans-two-trees',
    description:
      'Two trees with replaces of lengths 1 and 2, header leaves out of instance order with differing provenances (the third signature vector, PA-2)',
    bytes: () => encode(booleansTwoTreesInput()),
    code: undefined,
  },
  {
    name: 'mechanism',
    description: 'Two instances and the mechanism that hinges them, with its hash',
    bytes: mechanismTable,
    code: undefined,
  },
  {
    name: 'mechanism-not-carried',
    description: 'A mechanism named by its hash alone: the build has one that the table does not carry',
    bytes: () =>
      withHeader(mechanismTable(), (header) => {
        header.mechanism = { ref: header.mechanism!.ref };
      }),
    code: undefined,
  },
];

const lastEntry = (bytes: Uint8Array<ArrayBuffer>): SectionEntry => {
  const { sections } = headerOf(bytes).header;
  return sections.at(-1)!;
};

/** One fixture a `TABLE_` code, plus the frozen-tier negatives. */
// oxlint-disable-next-line max-lines -- One entry a code.
export const negativeCorpus: readonly CorpusEntry[] = [
  {
    name: 'magic-invalid',
    description: 'Prefix magic XXXX',
    code: 'TABLE_MAGIC_INVALID',
    bytes: () => {
      const bytes = plain();
      bytes.set(new TextEncoder().encode('XXXX'), 0);
      return bytes;
    },
  },
  {
    name: 'version-unsupported',
    description: 'Prefix magic TFT0, the built version 0',
    code: 'TABLE_VERSION_UNSUPPORTED',
    bytes: () => {
      const bytes = plain();
      bytes.set(new TextEncoder().encode('TFT0'), 0);
      return bytes;
    },
  },
  {
    name: 'header-invalid',
    description: 'A header key the contract does not define',
    code: 'TABLE_HEADER_INVALID',
    bytes: () =>
      withHeader(plain(), (header) => {
        header['extra'] = 1;
      }),
  },
  {
    name: 'mechanism-of-another-build',
    description: 'A mechanism whose root is not the one its hash was taken of',
    code: 'TABLE_HEADER_INVALID',
    bytes: () =>
      withHeader(mechanismTable(), (header) => {
        const { ref, value } = header.mechanism!;
        header.mechanism = { ref, value: { ...value, root: 'lid' } };
      }),
  },
  {
    name: 'mechanism-not-an-object',
    description: 'A mechanism whose value is a list',
    code: 'TABLE_HEADER_INVALID',
    bytes: () =>
      withHeader(mechanismTable(), (header) => {
        Object.assign(header.mechanism!, { value: [] });
      }),
  },
  {
    name: 'header-nested-too-deep',
    description: 'A mechanism with 100 lists one in the other',
    code: 'TABLE_LIMIT_EXCEEDED',
    bytes: () =>
      withHeader(mechanismTable(), (header) => {
        let value: unknown = [];
        for (let depth = 1; depth < 100; depth++) {
          value = [value];
        }
        header.mechanism = mechanismReference({ value });
      }),
  },
  {
    name: 'section-out-of-range',
    description: 'The body is 8 bytes short of the last section',
    code: 'TABLE_SECTION_OUT_OF_RANGE',
    bytes: () => {
      const bytes = plain();
      return bytes.slice(0, bytes.byteLength - 8);
    },
  },
  {
    name: 'section-misaligned',
    description: 'The last section starts 4 bytes past an 8-byte boundary',
    code: 'TABLE_SECTION_MISALIGNED',
    bytes: () => {
      const bytes = plain();
      const last = lastEntry(bytes);
      return withHeader(bytes, (header) => {
        header.sections = header.sections.map((entry) =>
          entry === header.sections.at(-1) ? { ...entry, offset: last.offset + 4, length: last.length - 4 } : entry,
        );
      });
    },
  },
  {
    name: 'section-length',
    description: 'The faces section is 4 bytes shorter than its six records',
    code: 'TABLE_SECTION_LENGTH',
    bytes: () =>
      withHeader(plain(), (header) => {
        header.sections = header.sections.map((entry) =>
          entry.name === 'faces' ? { ...entry, length: entry.length - 4 } : entry,
        );
      }),
  },
  {
    name: 'section-missing',
    description: "The cube's empty trimPoles section is not listed",
    code: 'TABLE_SECTION_MISSING',
    bytes: () =>
      withHeader(plain(), (header) => {
        header.sections = header.sections.filter((entry) => entry.name !== 'trimPoles');
      }),
  },
  {
    name: 'section-padding',
    description: 'Eight nonzero bytes after the last section',
    code: 'TABLE_SECTION_PADDING',
    bytes: () => {
      const bytes = plain();
      const out = new Uint8Array(bytes.byteLength + 8).fill(0xff);
      out.set(bytes);
      return out;
    },
  },
  {
    name: 'directory-mismatch',
    description: 'Word directory word 8 (global faces) is 7 for a table of 6 faces',
    code: 'TABLE_DIRECTORY_MISMATCH',
    bytes: () => withWord(plain(), 'directory', -1, 8, 7),
  },
  {
    name: 'face-record-invalid',
    description: 'Face 1 carries ordinal 5',
    code: 'TABLE_FACE_RECORD_INVALID',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 1, { words: { 5: 5 } });
      }),
  },
  {
    name: 'reference-out-of-range',
    description: 'Edge 0 names face 99 of 6',
    code: 'TABLE_REFERENCE_OUT_OF_RANGE',
    bytes: () => resign(withWord(plain(), 'edges', 0, 0, 99)),
  },
  {
    name: 'limit-exceeded',
    description: 'Edge 0 has 70,000 points (limit 65,536)',
    code: 'TABLE_LIMIT_EXCEEDED',
    bytes: () => withWord(plain(), 'edges', 0, 3, 70_000),
  },
  {
    name: 'structure-mismatch',
    description: "Loop 0's outer flag is cleared and the signature is not recomputed",
    code: 'TABLE_STRUCTURE_MISMATCH',
    bytes: () => withWord(plain(), 'loops', 0, 2, 0),
  },
  {
    name: 'loop-empty',
    description: 'Face 0 has a second loop with no curves',
    code: 'TABLE_LOOP_EMPTY',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { loops: [squareLoop(10), []] });
      }),
  },
  {
    name: 'loop-open',
    description: "Face 0's outer loop lacks its closing line",
    code: 'TABLE_LOOP_OPEN',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { loops: [squareLoop(10).slice(0, 3)] });
      }),
  },
  {
    name: 'internal-edge-loop',
    description: 'An internal edge of face 0 stored as a loop of one line: refused, never repaired by a host',
    code: 'TABLE_LOOP_OPEN',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, {
          loops: [squareLoop(10), [{ type: 'line', from: [2, 2], to: [8, 8] }]],
        });
      }),
  },
  {
    name: 'curve-degenerate',
    description: "A zero-length line in face 0's outer loop",
    code: 'TABLE_CURVE_DEGENERATE',
    bytes: () =>
      cube((faces) => {
        const loop = squareLoop(10);
        loop.splice(1, 0, { type: 'line', from: [10, 0], to: [10, 0] });
        withFace(faces, 0, { loops: [loop] });
      }),
  },
  {
    name: 'ids-missing',
    description: 'ids.complete false without faceIds and edgeIds',
    code: 'TABLE_IDS_MISSING',
    bytes: () =>
      withHeader(plain(), (header) => {
        header.ids = { ...header.ids, complete: false };
      }),
  },
  {
    name: 'ids-invalid',
    description: 'faceIds entry 0 is −2',
    code: 'TABLE_IDS_INVALID',
    bytes: () => withWord(idsIncomplete(), 'faceIds', 0, 0, -2),
  },
  {
    name: 'frame-invalid',
    description: "Face 0's frame is left-handed (z negated)",
    code: 'TABLE_FRAME_INVALID',
    bytes: () =>
      cube((faces) => {
        const surface = [...(faces[0]!.surface as number[])];
        for (const axis of [9, 10, 11]) {
          surface[axis] = -surface[axis]!;
        }
        withFace(faces, 0, { surface });
      }),
  },
  {
    name: 'mirrored-instance',
    description: 'The posed instance mirrored (determinant −1)',
    code: 'TABLE_FRAME_INVALID',
    bytes: () => posed([...posedTransform.slice(0, 6), 0, 0, -1, 30, 0, 0] as unknown as Transform),
  },
  {
    name: 'derived-invalid',
    description: "Face 0's box has min x above max x",
    code: 'TABLE_DERIVED_INVALID',
    bytes: () => withWord(plain(), 'faceBoxes', 0, 0, { f32: 100 }),
  },
  {
    name: 'face-kind-unknown',
    description: 'Face 5 is kind 11',
    code: 'TABLE_FACE_KIND_UNKNOWN',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 5, { kind: 11 });
      }),
  },
  {
    name: 'face-kind-retired',
    description: 'Face 5 is kind 5 (extrusion, retired)',
    code: 'TABLE_FACE_KIND_RETIRED',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 5, { kind: 5 });
      }),
  },
  {
    name: 'face-kind-reserved',
    description: 'Face 5 is kind 10 (helix, reserved)',
    code: 'TABLE_FACE_KIND_RESERVED',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 5, { kind: 10 });
      }),
  },
  {
    name: 'surface-record-invalid',
    description: 'A sphere of radius −1',
    code: 'TABLE_SURFACE_RECORD_INVALID',
    bytes: () => {
      const [face] = sphereFaces();
      return sphereWith([
        {
          ...face!,
          surface: [...(face!.surface as number[]).slice(0, 12), -1],
        },
      ]);
    },
  },
  {
    name: 'reserved-nonzero',
    description: 'Face 0 word 13 is 1',
    code: 'TABLE_RESERVED_NONZERO',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { reserved: [0, 0, 1, 0, 0] });
      }),
  },
  {
    name: 'offset-base-invalid',
    description: 'An offsetOf face naming itself',
    code: 'TABLE_OFFSET_BASE_INVALID',
    bytes: () => {
      const [sphere] = sphereFaces();
      const record = Uint32Array.from([
        ...[0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1].map((value) => bitsOfFloat(value)),
        1,
        bitsOfFloat(1),
        0,
        0,
      ]);
      return sphereWith([sphere!, { ...sphere!, kind: faceKind.offsetOf, surface: record }]);
    },
  },
  {
    name: 'nonfinite',
    description: 'Edge point 0 has x NaN',
    code: 'TABLE_NONFINITE',
    bytes: () => withWord(plain(), 'edgePoints', 0, 0, { f32: Number.NaN }),
  },
  {
    name: 'face-no-record',
    description: 'Face 5 has surface record offset NONE and no record',
    code: 'TABLE_FACE_NO_RECORD',
    bytes: () => {
      const faces = cubeFaces();
      withFace(faces, 5, { surface: [], words: { 1: none } });
      return encode(tableInput([cubePart(faces)]));
    },
  },
  {
    name: 'curve-type-unknown',
    description: "The last curve of face 5's loop is type 9",
    code: 'TABLE_CURVE_TYPE_UNKNOWN',
    bytes: () =>
      cube((faces) => {
        const loop = squareLoop(10);
        loop.splice(3, 1, { type: 'raw', words: [9, 0, 0, 0, 0, 0, 0, 0] });
        withFace(faces, 5, { loops: [loop] });
      }),
  },
  {
    name: 'curve-invalid',
    description: 'Face 0 sets vray without a type 3 curve',
    code: 'TABLE_CURVE_INVALID',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { flags: faceFlag.vray });
      }),
  },
  {
    name: 'arc-sweep-over-turn',
    description: 'Face 0 has a hole of one arc swept 4π, two turns (PA-2: |sweep| ≤ fround(2π))',
    code: 'TABLE_CURVE_INVALID',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, {
          loops: [
            squareLoop(10),
            [
              {
                type: 'arc',
                centre: [5, 5],
                radius: 2,
                start: 0,
                sweep: 4 * Math.PI,
              },
            ],
          ],
        });
      }),
  },
  {
    name: 'build-missing',
    description: 'build.kernel is empty',
    code: 'TABLE_BUILD_MISSING',
    bytes: () => encode(tableInput(undefined, { build: { ...tableInput().build, kernel: '' } })),
  },
  {
    name: 'tolerance-invalid',
    description: 'tolerance.surfaceFit is −1',
    code: 'TABLE_TOLERANCE_INVALID',
    bytes: () =>
      withHeader(plain(), (header) => {
        header.tolerance = { ...header.tolerance, surfaceFit: -1 };
      }),
  },
  {
    name: 'instance-invalid',
    description: 'Instance 0 names part 5 of 1',
    code: 'TABLE_INSTANCE_INVALID',
    bytes: () =>
      encode(
        tableInput(undefined, {
          instances: [{ part: 5, transform: identityTransform }],
        }),
      ),
  },
  {
    name: 'material-invalid',
    description: 'Part 0 names material 3 of 1',
    code: 'TABLE_MATERIAL_INVALID',
    bytes: () => encode(tableInput([{ ...cubePart(), material: 3 }])),
  },
  {
    name: 'component-invalid',
    description: 'Part 0 has an empty componentId',
    code: 'TABLE_COMPONENT_INVALID',
    bytes: () => encode(tableInput([{ ...cubePart(), componentId: '' }])),
  },
  {
    name: 'boolean-tree-invalid',
    description: 'The control tree [1, cut, 2] underflows',
    code: 'TABLE_BOOLEAN_TREE_INVALID',
    bytes: () => encode(booleansInput([1, 'cut', 2])),
  },
  {
    name: 'boolean-limit',
    description: 'One tree fusing 513 sphere operands (limit 512)',
    code: 'TABLE_BOOLEAN_LIMIT',
    bytes: () => {
      const count = 513;
      const instances: InstanceInput[] = Array.from({ length: count }, (_, index) => ({
        part: 0,
        transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, index * 20, 0, 0],
        operand: true,
      }));
      const postfix: Array<number | 'fuse'> = [0];
      for (let leaf = 1; leaf < count; leaf++) {
        postfix.push(leaf, 'fuse');
      }
      return encode(
        tableInput([spherePart()], {
          instances,
          booleans: {
            trees: [{ postfix, eps: 1e-4, replaces: [] }],
            leaves: instances.map((_, instance) => ({ instance, provenance: 'source' }) as const),
          },
        }),
      );
    },
  },
  {
    name: 'trim-outside-face',
    description: "Face 0's parameter box is [0, 5]² around a [0, 10]² loop",
    code: 'TABLE_TRIM_OUTSIDE_FACE',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { box: [0, 5, 0, 5] });
      }),
  },
  {
    name: 'untrimmed-with-loops',
    description: 'Face 0 sets untrimmed and keeps its loop',
    code: 'TABLE_FACE_RECORD_INVALID',
    bytes: () =>
      cube((faces) => {
        withFace(faces, 0, { flags: faceFlag.untrimmed });
      }),
  },
];
