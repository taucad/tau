import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { colour3mf, opaquePlyAlpha, readPlyVertices, sourceVertexColors } from '#assimp-vertex-colors.js';

/** The glTF vertex colour attribute. */
const color0 = 'COLOR_0';

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

const asciiPly = (properties: string, rows: string[], format = 'ascii'): Uint8Array<ArrayBuffer> =>
  encode(
    `ply\nformat ${format} 1.0\nelement vertex ${rows.length}\n${properties}element face 0\nproperty list uchar int vertex_index\nend_header\n${rows.join('\n')}\n`,
  );

const rgbaProperties =
  'property float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nproperty uchar alpha\n';

const binaryPly = (littleEndian: boolean, positionType: 'float' | 'double'): Uint8Array<ArrayBuffer> => {
  const header = encode(
    `ply\nformat binary_${littleEndian ? 'little' : 'big'}_endian 1.0\nelement vertex 2\nproperty ${positionType} x\nproperty ${positionType} y\nproperty ${positionType} z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nproperty uchar alpha\nend_header\n`,
  );
  const size = positionType === 'float' ? 4 : 8;
  const stride = 3 * size + 4;
  const bytes = new Uint8Array(header.byteLength + 2 * stride);
  bytes.set(header);
  const view = new DataView(bytes.buffer);
  for (let vertex = 0; vertex < 2; vertex++) {
    const base = header.byteLength + vertex * stride;
    for (let axis = 0; axis < 3; axis++) {
      const value = vertex + axis / 2;
      if (positionType === 'float') {
        view.setFloat32(base + axis * size, value, littleEndian);
      } else {
        view.setFloat64(base + axis * size, value, littleEndian);
      }
    }
    bytes.set([10 * vertex, 20, 30, 0], base + 3 * size);
  }
  return bytes;
};

describe('sourceVertexColors', () => {
  const document = (...types: Array<string | undefined>) => ({
    meshes: [
      {
        primitives: types.map((type, index) => ({ attributes: type === undefined ? {} : { [color0]: index } })),
      },
    ],
    accessors: types.map((type) => ({ type })),
  });

  it.each([
    ['no document', undefined, 'none'],
    ['no meshes', {}, 'none'],
    ['a mesh without primitives', { meshes: [{}] }, 'none'],
    ['a primitive without attributes', { meshes: [{ primitives: [{}] }] }, 'none'],
    ['VEC3 colours everywhere', document('VEC3', 'VEC3'), 'opaque'],
    ['a VEC4 colour', document('VEC3', 'VEC4'), 'alpha'],
    ['a missing accessor', { meshes: [{ primitives: [{ attributes: { [color0]: 4 } }] }] }, 'alpha'],
    ['colours on some primitives', document('VEC3', undefined), 'partial'],
  ] as const)('classifies %s', (_name, source, expected) => {
    expect(sourceVertexColors(source)).toBe(expected);
  });
});

describe('readPlyVertices', () => {
  it('reads ASCII positions and colours in file order', () => {
    const ply = asciiPly(rgbaProperties, ['0 0.5 1 255 0 0 0', '2 3 4 0 128 7 0']);
    const { positions, colors } = readPlyVertices(ply)!;
    expect([...positions]).toEqual([0, 0.5, 1, 2, 3, 4]);
    expect([...colors]).toEqual([255, 0, 0, 0, 128, 7]);
  });

  it.each([
    [true, 'float'],
    [false, 'float'],
    [true, 'double'],
  ] as const)('reads binary vertices (little endian %s, %s positions)', (littleEndian, type) => {
    const { positions, colors } = readPlyVertices(binaryPly(littleEndian, type))!;
    expect([...positions]).toEqual([0, 0.5, 1, 1, 1.5, 2]);
    expect([...colors]).toEqual([0, 20, 30, 10, 20, 30]);
  });

  it.each([
    ['a file that is not PLY', encode('solid cube\nendsolid\n')],
    ['a header without end', encode('ply\nformat ascii 1.0\nelement vertex 1\n')],
    ['an unknown format', asciiPly(rgbaProperties, ['0 0 0 0 0 0 0'], 'binary_middle_endian')],
    ['no elements', encode('ply\nformat ascii 1.0\nend_header\n')],
    ['faces before vertices', encode('ply\nformat ascii 1.0\nelement face 0\nend_header\n')],
    ['an unknown property type', asciiPly('property quad x\n', ['0'])],
    ['no colours', asciiPly('property float x\nproperty float y\nproperty float z\n', ['0 0 0'])],
    [
      'float colours',
      asciiPly(
        'property float x\nproperty float y\nproperty float z\nproperty float red\nproperty float green\nproperty float blue\n',
        ['0 0 0 1 1 1'],
      ),
    ],
    ['truncated binary vertices', binaryPly(true, 'float').slice(0, -1)],
  ])('refuses %s', (_name, bytes) => {
    expect(readPlyVertices(bytes)).toBeUndefined();
  });
});

describe('opaquePlyAlpha', () => {
  it('sets ASCII alpha to 255 and keeps the rest', () => {
    const ply = asciiPly(rgbaProperties, ['0 0 0 255 0 0 0', '1 1 1 0 255 0 0']);
    const text = new TextDecoder().decode(opaquePlyAlpha(ply));
    expect(text.split('end_header\n')[1]).toBe('0 0 0 255 0 0 255\n1 1 1 0 255 0 255\n');
  });

  it('sets binary alpha to 255 without touching other bytes', () => {
    const ply = binaryPly(true, 'float');
    const opaque = opaquePlyAlpha(ply);
    const changed = [...opaque].flatMap((byte, index) => (byte === ply[index] ? [] : [index]));
    expect(changed).toEqual([ply.byteLength - 17, ply.byteLength - 1]);
    expect(opaque[ply.byteLength - 1]).toBe(255);
  });

  it('leaves the bytes of a truncated binary vertex alone', () => {
    const ply = binaryPly(true, 'float').slice(0, -1);
    expect(opaquePlyAlpha(ply).byteLength).toBe(ply.byteLength);
  });

  it.each([
    ['without alpha', asciiPly('property float x\n', ['0'])],
    ['with float alpha', asciiPly('property float alpha\n', ['0'])],
    ['that is not PLY', encode('solid\n')],
  ])('returns a PLY %s unchanged', (_name, bytes) => {
    expect(opaquePlyAlpha(bytes)).toBe(bytes);
  });
});

describe('colour3mf', () => {
  const object = (id: number, vertices: number[][], triangle = '<triangle v1="0" v2="1" v3="2" />') =>
    `<object id="${id}" type="model"><mesh><vertices>${vertices
      .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}" />`)
      .join('')}</vertices><triangles>${triangle}</triangles></mesh></object>`;
  const model = (
    objects: string,
    namespace = ' xmlns:mat="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"',
  ) =>
    `<?xml version="1.0"?><model unit="millimeter"${namespace}><resources>${objects}</resources><build><item objectid="2"/></build></model>`;
  const archive = (xml: string, extra: Record<string, Uint8Array<ArrayBuffer>> = {}): Uint8Array<ArrayBuffer> =>
    zipSync({
      '[Content_Types].xml': encode('<Types/>'),
      '3D/3dmodel.model': encode(xml),
      ...extra,
    });
  const triangle = [
    [0, 0, 0],
    [1000, 0, 0],
    [0, 0, 1000],
  ];
  // PLY in glTF metres, y-up: 3MF (x, y, z) = 1000 × (x, -z, y).
  const vertices = {
    positions: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    colors: Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255]),
  };
  const read = (bytes: Uint8Array<ArrayBuffer>): string =>
    new TextDecoder().decode(unzipSync(bytes)['3D/3dmodel.model']);

  it('adds a colorgroup under the bound materials prefix and keeps the other parts', () => {
    const coloured = colour3mf(archive(model(object(2, triangle))), vertices)!;
    expect(read(coloured)).toContain(
      '<mat:colorgroup id="3"><mat:color color="#FF0000"/><mat:color color="#00FF00"/><mat:color color="#0000FF"/></mat:colorgroup>',
    );
    expect(read(coloured)).toContain('<triangle v1="0" v2="1" v3="2" pid="3" p1="0" p2="1" p3="2" />');
    expect(Object.keys(unzipSync(coloured))).toEqual(['[Content_Types].xml', '3D/3dmodel.model']);
  });

  it('declares the materials namespace when the model does not', () => {
    const xml = read(colour3mf(archive(model(object(2, triangle), '')), vertices)!);
    expect(xml).toContain('<model xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" unit');
    expect(xml).toContain('<m:colorgroup id="3">');
  });

  it('numbers one colorgroup per object after the largest resource id', () => {
    const shifted = triangle.map(([x, y, z]) => [x! + 5000, y!, z!]);
    const xml = read(
      colour3mf(archive(model(object(2, triangle) + object(7, shifted))), {
        positions: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 5, 1, 0]),
        colors: new Uint8Array(18).fill(17),
      })!,
    );
    expect([...xml.matchAll(/colorgroup id="(\d+)"/gu)].map(([, id]) => id)).toEqual(['8', '9']);
    expect(xml).toContain('pid="9" p1="0"');
  });

  it('merges PLY vertices split at a crease, as the 3MF writer does, keeping the first colour', () => {
    const split = {
      positions: Float64Array.from([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0]),
      colors: Uint8Array.from([255, 0, 0, 0, 255, 0, 9, 9, 9, 0, 0, 255, 9, 9, 9]),
    };
    expect(read(colour3mf(archive(model(object(2, triangle))), split)!)).toContain(
      '<mat:colorgroup id="3"><mat:color color="#FF0000"/><mat:color color="#00FF00"/><mat:color color="#0000FF"/></mat:colorgroup>',
    );
  });

  it('accepts a single repeated vertex', () => {
    const point = [
      [1, 1, 1],
      [1, 1, 1],
      [1, 1, 1],
    ];
    expect(colour3mf(archive(model(object(2, point))), vertices)).toBeDefined();
  });

  it.each([
    ['two model parts', archive(model(object(2, triangle)), { '3D/other.model': encode('<model/>') })],
    ['no objects', archive(model(''))],
    ['a different vertex count', archive(model(object(2, triangle.slice(0, 2))))],
    [
      'triangles that already have properties',
      archive(model(object(2, triangle, '<triangle v1="0" v2="1" v3="2" pid="1" />'))),
    ],
    [
      'vertices in another order',
      archive(
        model(
          object(2, [
            [0, 0, 0],
            [0, 0, 1000],
            [3000, 0, 0],
          ]),
        ),
      ),
    ],
  ])('refuses %s', (_name, bytes) => {
    expect(colour3mf(bytes, vertices)).toBeUndefined();
  });
});
