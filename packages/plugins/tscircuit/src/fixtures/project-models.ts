/**
 * Synthetic project models and footprints for the project-file tests: a box of a given size in every model format
 * the converter reads, written here so no vendor model enters the repository (blueprint R19). Sizes are millimetres.
 */

type Size = { readonly x: number; readonly y: number; readonly z: number };

/** Whether bit `bit` of a corner index is set. */
const hasBit = (index: number, bit: number): boolean => Math.floor(index / 2 ** bit) % 2 === 1;

/** The eight corners of a box from the origin, indexed by bits x (1), y (2), z (4). */
const corners = ({ x, y, z }: Size): Array<[number, number, number]> =>
  Array.from({ length: 8 }, (_, index) => [
    hasBit(index, 0) ? x : 0,
    hasBit(index, 1) ? y : 0,
    hasBit(index, 2) ? z : 0,
  ]);

/** The six faces as corner indices, counter-clockwise seen from outside, with their outward normals. */
const faces: ReadonlyArray<{ corners: [number, number, number, number]; normal: [number, number, number] }> = [
  { corners: [0, 2, 3, 1], normal: [0, 0, -1] },
  { corners: [4, 5, 7, 6], normal: [0, 0, 1] },
  { corners: [0, 1, 5, 4], normal: [0, -1, 0] },
  { corners: [2, 6, 7, 3], normal: [0, 1, 0] },
  { corners: [0, 4, 6, 2], normal: [-1, 0, 0] },
  { corners: [1, 3, 7, 5], normal: [1, 0, 0] },
];

/** The box's twelve triangles as corner indices. */
const triangles: Array<[number, number, number]> = faces.flatMap(({ corners: [a, b, c, d] }) => [
  [a, b, c],
  [a, c, d],
]);

/** A Wavefront OBJ box (Z up), from `at` (the origin by default). */
export const boxObject = (size: Size, at: readonly [number, number, number] = [0, 0, 0]): string =>
  [
    ...corners(size).map((point) => `v ${point.map((value, axis) => value + at[axis]!).join(' ')}`),
    ...triangles.map((triangle) => `f ${triangle.map((index) => index + 1).join(' ')}`),
    '',
  ].join('\n');

/** An ASCII STL box. */
export const boxStl = (size: Size): string => {
  const points = corners(size);
  const facets = faces.flatMap(({ corners: [a, b, c, d], normal }) =>
    [
      [a, b, c],
      [a, c, d],
    ].map((triangle) =>
      [
        `facet normal ${normal.join(' ')}`,
        'outer loop',
        ...triangle.map((index) => `vertex ${points[index]!.join(' ')}`),
        'endloop',
        'endfacet',
      ].join('\n'),
    ),
  );
  return ['solid box', ...facets, 'endsolid box', ''].join('\n');
};

/** A glTF document for the box, its buffer inlined as a `data:` URI, and the buffer bytes themselves. */
const boxGltfParts = (size: Size) => {
  const positions = new Float32Array(corners(size).flat());
  const indices = new Uint16Array(triangles.flat());
  const bytes = new Uint8Array(positions.byteLength + indices.byteLength);
  bytes.set(new Uint8Array(positions.buffer), 0);
  bytes.set(new Uint8Array(indices.buffer), positions.byteLength);
  const json = {
    asset: { version: '2.0', generator: 'Tau test fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    // eslint-disable-next-line @typescript-eslint/naming-convention -- glTF attribute semantic.
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [size.x, size.y, size.z],
      },
      { bufferView: 1, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
    ],
    buffers: [{ byteLength: bytes.byteLength }],
  };
  return { json, bytes };
};

/** A glTF (JSON) box with its buffer embedded as a base64 `data:` URI. */
export const boxGltf = (size: Size): string => {
  const { json, bytes } = boxGltfParts(size);
  const [buffer] = json.buffers;
  // oxlint-disable-next-line no-restricted-globals -- test fixture; Node has btoa
  const uri = `data:application/octet-stream;base64,${btoa(String.fromCodePoint(...bytes))}`;
  return JSON.stringify({ ...json, buffers: [{ ...buffer, uri }] });
};

/** A binary glTF (GLB) box. */
export const boxGlb = (size: Size): Uint8Array<ArrayBuffer> => {
  const { json, bytes } = boxGltfParts(size);
  const pad = (data: Uint8Array<ArrayBuffer>, fill: number) => {
    const padded = new Uint8Array(Math.ceil(data.byteLength / 4) * 4).fill(fill);
    padded.set(data);
    return padded;
  };
  const jsonChunk = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binChunk = pad(bytes, 0);
  const glb = new Uint8Array(12 + 8 + jsonChunk.byteLength + 8 + binChunk.byteLength);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.byteLength, true);
  view.setUint32(12, jsonChunk.byteLength, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  glb.set(jsonChunk, 20);
  const binAt = 20 + jsonChunk.byteLength;
  view.setUint32(binAt, binChunk.byteLength, true);
  view.setUint32(binAt + 4, 0x00_4e_49_42, true);
  glb.set(binChunk, binAt + 8);
  return glb;
};

const real = (value: number): string => {
  const text = String(value);
  return text.includes('.') || text.includes('e') ? text : `${text}.`;
};

/**
 * An AP214 STEP box: one manifold solid of six planar faces, from `at` (the origin by default), so a test can author it
 * in a KiCad footprint's frame.
 */
export const boxStep = (size: Size, at: readonly [number, number, number] = [0, 0, 0]): string => {
  const lines: string[] = [];
  let next = 1;
  const entity = (text: string): string => {
    const id = `#${next++}`;
    lines.push(`${id}=${text};`);
    return id;
  };
  const point = (coordinates: readonly number[]) =>
    entity(`CARTESIAN_POINT('',(${coordinates.map((value) => real(value)).join(',')}))`);
  const direction = (coordinates: readonly number[]) =>
    entity(`DIRECTION('',(${coordinates.map((value) => real(value)).join(',')}))`);

  const application = entity("APPLICATION_CONTEXT('automotive design')");
  entity(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${application})`);
  const productContext = entity(`PRODUCT_CONTEXT('',${application},'mechanical')`);
  const product = entity(`PRODUCT('box','box','',(${productContext}))`);
  const formation = entity(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
  const definitionContext = entity(`PRODUCT_DEFINITION_CONTEXT('part definition',${application},'design')`);
  const definition = entity(`PRODUCT_DEFINITION('design','',${formation},${definitionContext})`);
  const shape = entity(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
  const length = entity('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))');
  const angle = entity('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))');
  const solidAngle = entity('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())');
  const uncertainty = entity(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${length},'distance_accuracy_value','')`,
  );
  const context = entity(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty})) ` +
      `GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solidAngle})) REPRESENTATION_CONTEXT('',''))`,
  );

  const points = corners(size).map((corner) => corner.map((value, axis) => value + at[axis]!));
  const vertices = points.map((coordinates) => entity(`VERTEX_POINT('',${point(coordinates)})`));
  const edges = new Map<string, { id: string; from: number }>();
  const edgeOf = (from: number, to: number): string => {
    const key = [Math.min(from, to), Math.max(from, to)].join('-');
    let edge = edges.get(key);
    if (!edge) {
      const start = points[from]!;
      const end = points[to]!;
      const delta = end.map((value, axis) => value - start[axis]!);
      const span = Math.hypot(...delta);
      const vector = entity(`VECTOR('',${direction(delta.map((value) => value / span))},${real(span)})`);
      const line = entity(`LINE('',${point(start)},${vector})`);
      edge = { id: entity(`EDGE_CURVE('',${vertices[from]},${vertices[to]},${line},.T.)`), from };
      edges.set(key, edge);
    }
    return entity(`ORIENTED_EDGE('',*,*,${edge.id},${edge.from === from ? '.T.' : '.F.'})`);
  };
  const faceIds = faces.map(({ corners: loop, normal }) => {
    const oriented = loop.map((from, index) => edgeOf(from, loop[(index + 1) % loop.length]!));
    const edgeLoop = entity(`EDGE_LOOP('',(${oriented.join(',')}))`);
    const bound = entity(`FACE_OUTER_BOUND('',${edgeLoop},.T.)`);
    const reference = normal[0] === 0 ? [1, 0, 0] : [0, 1, 0];
    const placement = entity(
      `AXIS2_PLACEMENT_3D('',${point(points[loop[0]]!)},${direction(normal)},${direction(reference)})`,
    );
    const plane = entity(`PLANE('',${placement})`);
    return entity(`ADVANCED_FACE('',(${bound}),${plane},.T.)`);
  });
  const shell = entity(`CLOSED_SHELL('',(${faceIds.join(',')}))`);
  const solid = entity(`MANIFOLD_SOLID_BREP('box',${shell})`);
  const origin = entity(`AXIS2_PLACEMENT_3D('',${point([0, 0, 0])},${direction([0, 0, 1])},${direction([1, 0, 0])})`);
  const representation = entity(`ADVANCED_BREP_SHAPE_REPRESENTATION('box',(${origin},${solid}),${context})`);
  entity(`SHAPE_DEFINITION_REPRESENTATION(${shape},${representation})`);

  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('Tau test fixture box'),'2;1');",
    "FILE_NAME('box.step','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
};

/**
 * A KiCad footprint of two SMD pads 2 mm apart, a through-hole pad, an unplated hole and one silkscreen line, in the
 * current `footprint` form. Pad 1 sits at KiCad (-1, 0.5), which is tscircuit (-1, -0.5).
 */
export const twoPadKicadFootprint = `(footprint "TauTwoPad" (version 20240108) (generator "tau-test")
  (layer "F.Cu")
  (fp_text reference "REF**" (at 0 -2) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (fp_line (start -2 -1.5) (end 2 -1.5) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
  (fp_line (start -2 1.5) (end 2 1.5) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))
  (pad "1" smd roundrect (at -1 0.5) (size 0.8 1.2) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25))
  (pad "2" smd rect (at 1 0.5 90) (size 0.8 1.2) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "3" thru_hole circle (at 0 -1) (size 1.6 1.6) (drill 0.8) (layers "*.Cu" "*.Mask"))
  (pad "" np_thru_hole circle (at 2.5 0) (size 1 1) (drill 1) (layers "*.Cu" "*.Mask"))
  (model "\${KICAD8_3DMODEL_DIR}/Tau.3dshapes/TauTwoPad.wrl" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
)
`;
