/* oxlint-disable no-bitwise -- faceInfo words are bit fields. */
import { readFileSync } from 'node:fs';
import { identityTransform, readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTablePartInput } from '@taucad/brep-table-core';
import { describe, expect, it } from 'vitest';
import { decodeTfn2Part, tfn2HeaderBytes, tfn2IssueCodes, tfn2Magic, tfn2Version } from '#tfn2.js';
import type { Tfn2Host, Tfn2IssueCode, Tfn2Part } from '#tfn2.js';

/**
 * The fork's golden buffer (replicad `native-kernel-extensions`,
 * `packages/replicad-opencascadejs/__tests__/fixtures/face-table/box-10x20x30.tfn2`): `BRepPrimAPI_MakeBox(10, 20, 30)`
 * extracted with `(0.1, 0.5, 0)`, buffer version 3, id sections zeroed.
 */
const golden = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL('fixtures/box-10x20x30.tfn2', import.meta.url)));

/**
 * A buffer from fork release 5 whose loop the extractor closed: the fork's one-face `card-holder-face-gap.brep`
 * extracted with `(0.1, 0.5, 0)`, buffer version 3, id sections zeroed. The kernel leaves two gaps of up to 0.096 mm
 * between its trims, each within its shared vertex's tolerance.
 */
const goldenClosure = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL('fixtures/card-holder-face-gap.tfn2', import.meta.url)));

const host: Tfn2Host = {
  name: 'box',
  componentId: 'box-component',
  selector: 'part:box',
};

/** The 32-bit sections a part input carries, with their `TFN2` directory word. */
const carried = [
  ['faces', 4],
  ['surfaces', 6],
  ['loops', 8],
  ['curves', 10],
  ['trimPoles', 12],
  ['edges', 14],
  ['edgePoints', 16],
] as const;

const view = (bytes: Uint8Array<ArrayBuffer>): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const getWord = (bytes: Uint8Array<ArrayBuffer>, word: number): number => view(bytes).getUint32(word * 4, true);
const setWord = (bytes: Uint8Array<ArrayBuffer>, word: number, value: number): void => {
  view(bytes).setUint32(word * 4, value, true);
};

/** The golden buffer with `extra` zero bytes appended. */
const grown = (extra: number): Uint8Array<ArrayBuffer> => {
  const source = golden();
  const bytes = new Uint8Array(source.byteLength + extra);
  bytes.set(source);
  return bytes;
};

const decoded = (bytes: Uint8Array<ArrayBuffer>, options: Tfn2Host = host): Tfn2Part => {
  const result = decodeTfn2Part(bytes, options);
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

const codes = (bytes: Uint8Array<ArrayBuffer>): Tfn2IssueCode[] => {
  const result = decodeTfn2Part(bytes, host);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
};

const written = (part: FaceTablePartInput): Uint8Array<ArrayBuffer> => {
  const result = writeFaceTable({
    build: {
      kernel: 'replicad',
      kernelVersion: 'test',
      extractor: 'tfn2',
      extractorVersion: String(tfn2Version),
    },
    parts: [part],
    instances: [{ part: 0, transform: identityTransform }],
    materials: [
      {
        authored: false,
        colour: [0.5, 0.5, 0.5],
        opacity: 1,
        roughness: 0.5,
        metallic: 0,
      },
    ],
    edgeTolerance: { linear: 0.1, angular: 0.5 },
  });
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => `${issue.code} ${issue.message}`).join('; '));
  }
  return result.value;
};

describe('decodeTfn2Part on the golden box buffer', () => {
  it('reads the header and every section', () => {
    const bytes = golden();
    expect(getWord(bytes, 0)).toBe(tfn2Magic);
    expect(bytes.byteLength).toBe(5616);
    const { part, kernelIds, faceInfo, fatalFaces, diagnostics, statistics } = decoded(bytes);
    expect(part).toMatchObject({ ...host, closed: true, material: 0 });
    expect(part.tolerance).toEqual({ trimApproximation: 0, surfaceFit: 0 });
    expect(part.sections.faces).toHaveLength(6 * 16);
    expect(part.sections.loops).toHaveLength(6 * 4);
    expect(part.sections.curves).toHaveLength(24 * 8);
    expect(part.sections.edges).toHaveLength(12 * 4);
    expect(part.sections.edgePoints).toHaveLength(24 * 3);
    expect(part.shadows!.surfaces).toHaveLength(part.sections.surfaces.length);
    expect(part.shadows!.faces).toHaveLength(part.sections.faces.length);
    expect([...part.parameterMaps!]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(part.ids).toBeUndefined();
    expect([...kernelIds.faces]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(kernelIds.edges).toHaveLength(12);
    expect(faceInfo).toHaveLength(6);
    expect(fatalFaces).toEqual([]);
    expect(diagnostics).toEqual([]);
    expect(statistics).toEqual({
      bezierPatches: 0,
      approximatedTrims: 0,
      fittedSurfaces: 0,
      diagnosticLines: 0,
      leftHandedFrames: 0,
      exactRevolutions: 0,
      exactExtrusions: 0,
      skippedInternalEdges: 0,
      skippedSlitEdges: 0,
      skippedWires: 0,
      unorderedLoops: 0,
      droppedUntrimmedLoops: 0,
      droppedDegenerateTrims: 0,
      closedGaps: 0,
      kernelClosure: 0,
    });
  });

  it('writes a strict table whose part sections equal the buffer byte for byte (W27)', () => {
    const bytes = golden();
    const read = readFaceTable(written(decoded(bytes).part), { strict: true });
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(read.value.header.parts[0]!.counts.faces).toBe(6);
    for (const [name, word] of carried) {
      const offset = getWord(bytes, word);
      const expected = bytes.slice(offset, offset + getWord(bytes, word + 1));
      const actual = read.value.words(0, name);
      expect(new Uint8Array(actual.buffer, actual.byteOffset, actual.byteLength), name).toEqual(expected);
    }
  });

  it('is deterministic and does not keep or change its input', () => {
    const bytes = golden();
    const first = decoded(bytes);
    expect(bytes).toEqual(golden());
    expect(first.part.sections.faces.buffer).not.toBe(bytes.buffer);
    expect(written(decoded(bytes).part)).toEqual(written(first.part));
  });

  it('decodes a buffer that is not aligned in its backing store', () => {
    const source = golden();
    const backing = new Uint8Array(source.byteLength + 3);
    backing.set(source, 3);
    const shifted = backing.subarray(3);
    expect(written(decoded(shifted).part)).toEqual(written(decoded(source).part));
  });

  it('carries the mesh view ids when the host gives them', () => {
    const mesh = {
      faces: Int32Array.of(0, 0, 0, 0, 0, 0),
      edges: new Int32Array(12),
    };
    const { part, kernelIds } = decoded(golden(), { ...host, meshIds: mesh });
    expect(part.ids).toEqual({ kernel: kernelIds, mesh });
  });

  it('normalises the left-handed frame of a plane, which keeps its reversed flag', () => {
    const bytes = golden();
    const surfaces = getWord(bytes, 6);
    const shadows = getWord(bytes, 26);
    const before = decoded(bytes).part;
    for (const word of [9, 10, 11]) {
      const float = view(bytes).getFloat32(surfaces + word * 4, true);
      view(bytes).setFloat32(surfaces + word * 4, -float, true);
      view(bytes).setFloat64(shadows + word * 8, -float, true);
    }
    const after = decoded(bytes).part;
    expect([...after.sections.surfaces.subarray(0, 12)]).toEqual([...before.sections.surfaces.subarray(0, 12)]);
    expect([...after.sections.faces]).toEqual([...before.sections.faces]);
  });
});

describe('decodeTfn2Part: loop conformance statistics (PA-3)', () => {
  it('reports a closure of the kernel apart from the trim approximation', () => {
    const { part, fatalFaces, statistics } = decoded(goldenClosure());
    expect(statistics).toMatchObject({ droppedDegenerateTrims: 0, closedGaps: 2 });
    expect(statistics.kernelClosure).toBeCloseTo(0.0956, 3);
    expect(part.tolerance).toEqual({ trimApproximation: 0, surfaceFit: 0 });
    expect(fatalFaces).toEqual([]);
    expect(readFaceTable(written(part), { strict: true }).ok).toBe(true);
  });

  it('reads `f64` words 13 to 15, and none of them changes the part or refuses it', () => {
    const bytes = golden();
    const before = decoded(bytes);
    for (const [word, value] of [
      [13, 20],
      [14, 2],
      [15, 0.5],
    ] as const) {
      view(bytes).setFloat64(256 + word * 8, value, true);
    }
    const after = decoded(bytes);
    expect(after.statistics).toEqual({
      ...before.statistics,
      droppedDegenerateTrims: 20,
      closedGaps: 2,
      kernelClosure: 0.5,
    });
    expect(after.part).toEqual(before.part);
  });
});

describe('decodeTfn2Part: faceInfo (PA-1 questions 3 and 5)', () => {
  const faceInfoOffset = (bytes: Uint8Array<ArrayBuffer>): number => getWord(bytes, 53);

  it('returns the parameter maps and the faces with a fatal failure', () => {
    const bytes = golden();
    const at = faceInfoOffset(bytes);
    const info = [1 | (1 << 16), 2 | (1 << 8) | (6 << 16), 3, (2 << 8) | (1 << 16), (3 << 8) | (7 << 16), 0];
    for (const [face, value] of info.entries()) {
      view(bytes).setUint32(at + face * 4, value, true);
    }
    setWord(bytes, 52, 3);
    const { part, fatalFaces, faceInfo } = decoded(bytes);
    expect([...part.parameterMaps!]).toEqual([1, 2, 3, 0, 0, 0]);
    expect([...faceInfo]).toEqual(info);
    expect(fatalFaces).toEqual([
      { face: 1, cause: 'no-record', surfaceClass: 6 },
      { face: 3, cause: 'trim-dropped', surfaceClass: 1 },
      { face: 4, cause: 'wire-dropped', surfaceClass: 7 },
    ]);
  });

  it('refuses a fatal-face count that disagrees with faceInfo', () => {
    const bytes = golden();
    view(bytes).setUint32(faceInfoOffset(bytes), 1 << 8, true);
    expect(codes(bytes)).toEqual(['TFN2_FACE_INFO_INVALID']);
  });

  it.each([
    ['a reserved bit', 1 << 4],
    ['map bit 2', 4],
    ['an unknown cause', 4 << 8],
  ])('refuses %s', (_name, value) => {
    const bytes = golden();
    view(bytes).setUint32(faceInfoOffset(bytes), value, true);
    expect(codes(bytes)).toEqual(['TFN2_FACE_INFO_INVALID']);
  });
});

describe('decodeTfn2Part: diagnostics', () => {
  /** The golden buffer with an 8-byte diagnostics section moved in before `faceInfo`. */
  const withDiagnostics = (text: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
    const bytes = grown(8);
    const faceInfo = bytes.slice(5592, 5616);
    bytes.set(text, 5592);
    bytes.set(faceInfo, 5600);
    setWord(bytes, 34, 5592);
    setWord(bytes, 35, text.byteLength);
    setWord(bytes, 53, 5600);
    return bytes;
  };

  it('splits the lines', () => {
    expect(decoded(withDiagnostics(new TextEncoder().encode('a 1\nb 2\n'))).diagnostics).toEqual(['a 1', 'b 2']);
  });

  it('refuses text that is not UTF-8', () => {
    expect(codes(withDiagnostics(Uint8Array.of(0xff, 0xfe)))).toEqual(['TFN2_DIAGNOSTICS_INVALID']);
  });
});

describe('decodeTfn2Part: loop and curve ranges', () => {
  /** The golden buffer with face 0 a left-handed cylinder, so `normalizeFrames` would walk its loops. */
  const leftHandedCylinder = (): Uint8Array<ArrayBuffer> => {
    const bytes = golden();
    const faces = getWord(bytes, 4);
    const surfaces = getWord(bytes, 6);
    const shadows = getWord(bytes, 26);
    view(bytes).setUint32(faces, 1, true);
    for (const word of [9, 10, 11]) {
      const float = view(bytes).getFloat32(surfaces + word * 4, true);
      view(bytes).setFloat32(surfaces + word * 4, -float, true);
      view(bytes).setFloat64(shadows + word * 8, -float, true);
    }
    return bytes;
  };

  it('refuses a loop count of 0xffffffff without walking it', () => {
    const bytes = leftHandedCylinder();
    view(bytes).setUint32(getWord(bytes, 4) + 3 * 4, 0xff_ff_ff_ff, true);
    const started = performance.now();
    const result = decodeTfn2Part(bytes, host);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.ok ? [] : result.issues.map(({ code, section, face }) => ({ code, section, face }))).toEqual([
      { code: 'TFN2_RANGE_INVALID', section: 'faces', face: 0 },
    ]);
  });

  it('refuses a first loop past the loop records', () => {
    const bytes = golden();
    view(bytes).setUint32(getWord(bytes, 4) + 5 * 16 * 4 + 2 * 4, 0xff_ff_ff_f0, true);
    expect(codes(bytes)).toEqual(['TFN2_RANGE_INVALID']);
  });

  it('refuses a curve count past the curve records', () => {
    const bytes = leftHandedCylinder();
    view(bytes).setUint32(getWord(bytes, 8) + 4, 0xff_ff_ff_ff, true);
    expect(codes(bytes)).toEqual(['TFN2_RANGE_INVALID']);
  });

  it('refuses a face that shares the loops of the face before it', () => {
    const bytes = leftHandedCylinder();
    const faces = getWord(bytes, 4);
    view(bytes).setUint32(faces + 16 * 4 + 2 * 4, view(bytes).getUint32(faces + 2 * 4, true), true);
    const result = decodeTfn2Part(bytes, host);
    expect(result.ok ? [] : result.issues.map(({ code, section, face }) => ({ code, section, face }))).toEqual([
      { code: 'TFN2_RANGE_INVALID', section: 'faces', face: 1 },
    ]);
  });

  it('admits an empty loop or curve range wherever it starts', () => {
    const bytes = leftHandedCylinder();
    const faces = getWord(bytes, 4);
    const loops = getWord(bytes, 8);
    view(bytes).setUint32(faces + 16 * 4 + 2 * 4, 0, true);
    view(bytes).setUint32(faces + 16 * 4 + 3 * 4, 0, true);
    view(bytes).setUint32(loops + 4 * 4, 0, true);
    view(bytes).setUint32(loops + 4 * 4 + 4, 0, true);
    expect(decodeTfn2Part(bytes, host).ok).toBe(true);
  });

  it('refuses a loop that shares the curves of the loop before it', () => {
    const bytes = leftHandedCylinder();
    const loops = getWord(bytes, 8);
    view(bytes).setUint32(loops + 4 * 4, view(bytes).getUint32(loops, true), true);
    expect(codes(bytes)).toEqual(['TFN2_RANGE_INVALID']);
  });
});

describe('decodeTfn2Part: refusals (rev2-fork S5)', () => {
  it('lists its codes in report order', () => {
    expect(tfn2IssueCodes[0]).toBe('TFN2_TRUNCATED');
    expect(tfn2HeaderBytes).toBe(384);
  });

  it.each([
    ['an empty buffer', new Uint8Array(0)],
    ['a buffer cut inside the header', golden().slice(0, 200)],
  ])('refuses %s as truncated', (_name, bytes) => {
    expect(codes(bytes)).toEqual(['TFN2_TRUNCATED']);
  });

  it('refuses garbage as not TFN2', () => {
    const bytes = Uint8Array.from({ length: 1024 }, (_, index) => (index * 7919 + 13) % 251);
    expect(codes(bytes)).toEqual(['TFN2_MAGIC_INVALID']);
  });

  it('refuses the TFN1 magic', () => {
    const bytes = golden();
    setWord(bytes, 0, 0x31_4e_46_54);
    expect(codes(bytes)).toEqual(['TFN2_MAGIC_INVALID']);
  });

  it.each([2, 4])('refuses buffer version %i', (version) => {
    const bytes = golden();
    setWord(bytes, 1, version);
    const result = decodeTfn2Part(bytes, host);
    expect(result.ok ? [] : result.issues).toEqual([
      expect.objectContaining({
        code: 'TFN2_VERSION_UNSUPPORTED',
        rule: 3,
        word: 1,
      }),
    ]);
  });

  it.each([
    ['a 256-byte header', 2, 256],
    ['16 sections', 3, 16],
    ['a reserved flag', 43, 3],
    ['a reserved header word', 60, 1],
  ])('refuses %s', (_name, word, value) => {
    const bytes = golden();
    setWord(bytes, word, value);
    expect(codes(bytes)).toEqual(['TFN2_HEADER_INVALID']);
  });

  it('refuses a buffer cut inside a section', () => {
    // The sections faces64, diagnostics and faceInfo end past byte 5000.
    expect(codes(golden().slice(0, 5000))).toEqual(Array.from({ length: 3 }, () => 'TFN2_SECTION_OUT_OF_RANGE'));
  });

  it('refuses sections that overlap', () => {
    const bytes = golden();
    setWord(bytes, 6, getWord(bytes, 4));
    expect(codes(bytes)).toEqual(['TFN2_SECTION_OUT_OF_RANGE']);
  });

  it('refuses a misaligned section', () => {
    const bytes = grown(8);
    bytes.copyWithin(5596, 5592, 5616);
    setWord(bytes, 53, 5596);
    expect(codes(bytes)).toEqual(['TFN2_SECTION_MISALIGNED']);
  });

  it('refuses section lengths that disagree with the counts', () => {
    const bytes = golden();
    setWord(bytes, 36, 7);
    // The sections faces, faceBoxes, faceIds and faceInfo; the shadow faces64 is checked against faces, not the count.
    expect(codes(bytes)).toEqual(Array.from({ length: 4 }, () => 'TFN2_SECTION_LENGTH'));
  });

  it('refuses a shadow that is not twice its section', () => {
    const bytes = golden();
    setWord(bytes, 27, getWord(bytes, 27) - 8);
    expect(codes(bytes)).toEqual(['TFN2_SHADOW_LENGTH']);
  });

  it('refuses a curve count that disagrees with the curves section', () => {
    const bytes = golden();
    setWord(bytes, 38, 23);
    expect(codes(bytes)).toEqual(['TFN2_SECTION_LENGTH']);
  });
});
