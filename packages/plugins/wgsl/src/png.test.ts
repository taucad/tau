// @vitest-environment node
/* oxlint-disable no-bitwise -- a PNG chunk's CRC is computed over bit fields. */
import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { PngError, decodePng, readPngSize } from '#png.js';
import { loadTexture } from '#textures.js';

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

const chunk = (type: string, data: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(
    [...type].map((letter) => letter.codePointAt(0)!),
    4,
  );
  out.set(data, 8);
  let crc = 0xff_ff_ff_ff;
  for (const byte of out.subarray(4, 8 + data.length)) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  view.setUint32(8 + data.length, (crc ^ 0xff_ff_ff_ff) >>> 0);
  return out;
};

type PngOptions = Readonly<{
  width: number;
  height: number;
  depth: number;
  colorType: number;
  /** Filtered scanlines: each row starts with its filter byte. */
  rows: ReadonlyArray<readonly number[]>;
  palette?: readonly number[];
  transparency?: readonly number[];
  interlace?: number;
  /** The zlib stream to store as IDAT instead of the compressed rows. */
  idat?: Uint8Array<ArrayBuffer>;
}>;

const png = (options: PngOptions): Uint8Array<ArrayBuffer> => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, options.width);
  view.setUint32(4, options.height);
  header.set([options.depth, options.colorType, 0, 0, options.interlace ?? 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...(options.palette ? [chunk('PLTE', new Uint8Array(options.palette))] : []),
    ...(options.transparency ? [chunk('tRNS', new Uint8Array(options.transparency))] : []),
    chunk('IDAT', options.idat ?? zlibSync(new Uint8Array(options.rows.flat()))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/**
 * A zlib stream that inflates to `size` zero bytes: one fixed-Huffman block of a literal 0 and then length-258,
 * distance-1 matches, 13 bits each. 256 MiB costs about 1.6 MB and a few milliseconds to build.
 *
 * @param size - Inflated bytes.
 * @returns The stream.
 */
const zeroBomb = (size: number): Uint8Array<ArrayBuffer> => {
  const matches = Math.ceil((size - 1) / 258);
  const out = new Uint8Array(2 + Math.ceil((3 + 8 + matches * 13 + 7) / 8) + 4);
  out.set([0x78, 0x01]);
  let bit = 16;
  /** Write `count` bits of `value`, least significant first (header fields). */
  const bits = (value: number, count: number): void => {
    for (let index = 0; index < count; index += 1, bit += 1) {
      out[bit >> 3]! |= ((value >> index) & 1) << (bit & 7);
    }
  };
  /** Write a Huffman code, most significant bit first. */
  const code = (value: number, count: number): void => {
    for (let index = count - 1; index >= 0; index -= 1, bit += 1) {
      out[bit >> 3]! |= ((value >> index) & 1) << (bit & 7);
    }
  };
  bits(1, 1); // Final block
  bits(1, 2); // Fixed Huffman codes
  code(0x30, 8); // Literal 0
  for (let index = 0; index < matches; index += 1) {
    code(0b1100_0101, 8); // Length 258
    code(0, 5); // Distance 1
  }
  code(0, 7); // End of block
  new DataView(out.buffer).setUint32(out.length - 4, 1 + ((matches * 258 + 1) % 65_521) * 65_536);
  return out;
};

describe('decodePng', () => {
  it('should read the size from the header', () => {
    expect(
      readPngSize(
        png({
          width: 3,
          height: 2,
          depth: 8,
          colorType: 0,
          rows: [
            [0, 1, 2, 3],
            [0, 4, 5, 6],
          ],
        }),
      ),
    ).toEqual({
      width: 3,
      height: 2,
    });
  });

  it('should decode 8-bit grey to one channel', () => {
    const decoded = decodePng(
      png({
        width: 2,
        height: 2,
        depth: 8,
        colorType: 0,
        rows: [
          [0, 10, 20],
          [0, 30, 40],
        ],
      }),
    );

    expect(decoded).toMatchObject({ width: 2, height: 2, channels: 1 });
    expect([...decoded.texels]).toEqual([10, 20, 30, 40]);
  });

  it('should undo the Sub, Up, Average and Paeth filters', () => {
    // Two RGB pixels a row: Sub on row 0, Up on row 1, Average on row 2, Paeth on row 3.
    const decoded = decodePng(
      png({
        width: 2,
        height: 4,
        depth: 8,
        colorType: 2,
        rows: [
          [1, 10, 20, 30, 5, 5, 5],
          [2, 1, 1, 1, 1, 1, 1],
          [3, 6, 11, 16, 9, 9, 9],
          [4, 1, 1, 1, 1, 1, 1],
        ],
      }),
    );

    expect(decoded.channels).toBe(4);
    expect([...decoded.texels]).toEqual(
      [
        [10, 20, 30, 255, 15, 25, 35, 255],
        [11, 21, 31, 255, 16, 26, 36, 255],
        [11, 21, 31, 255, 22, 32, 42, 255],
        [12, 22, 32, 255, 23, 33, 43, 255],
      ].flat(),
    );
  });

  it('should keep the high byte of a 16-bit sample', () => {
    const decoded = decodePng(
      png({ width: 2, height: 1, depth: 16, colorType: 0, rows: [[0, 0x12, 0x34, 0xab, 0xcd]] }),
    );

    expect([...decoded.texels]).toEqual([0x12, 0xab]);
  });

  it('should expand a 2-bit palette with its transparency', () => {
    const decoded = decodePng(
      png({
        width: 3,
        height: 1,
        depth: 2,
        colorType: 3,
        palette: [255, 0, 0, 0, 255, 0, 0, 0, 255],
        transparency: [128],
        // Indices 0, 1, 2 packed high bits first: 0b00_01_10_00.
        rows: [[0, 0b0001_1000]],
      }),
    );

    expect([...decoded.texels]).toEqual([255, 0, 0, 128, 0, 255, 0, 255, 0, 0, 255, 255]);
  });

  it('should decode grey with alpha to RGBA', () => {
    const decoded = decodePng(png({ width: 1, height: 1, depth: 8, colorType: 4, rows: [[0, 90, 40]] }));

    expect(decoded.channels).toBe(4);
    expect([...decoded.texels]).toEqual([90, 90, 90, 40]);
  });

  it('should make the tRNS colour of an RGB image transparent', () => {
    const decoded = decodePng(
      png({
        width: 2,
        height: 1,
        depth: 8,
        colorType: 2,
        transparency: [0, 7, 0, 8, 0, 9],
        rows: [[0, 7, 8, 9, 7, 8, 10]],
      }),
    );

    expect([...decoded.texels]).toEqual([7, 8, 9, 0, 7, 8, 10, 255]);
  });

  it('should refuse an interlaced PNG', () => {
    expect(() => decodePng(png({ width: 1, height: 1, depth: 8, colorType: 0, rows: [[0, 1]], interlace: 1 }))).toThrow(
      PngError,
    );
  });

  it('should refuse a file that is not a PNG', () => {
    expect(() => decodePng(new Uint8Array(40))).toThrow('The file is not a PNG.');
  });

  it('should refuse a colour type it does not read', () => {
    expect(() => decodePng(png({ width: 1, height: 1, depth: 8, colorType: 5, rows: [[0, 1]] }))).toThrow(
      'Unsupported PNG (colour type 5, 8-bit).',
    );
  });

  it('should refuse a decompression bomb after inflating no more than the header size', () => {
    // A 16 x 16 grey header needs 16 * 17 bytes; the IDAT inflates to 256 MiB (bug B1).
    const bomb = png({
      width: 16,
      height: 16,
      depth: 8,
      colorType: 0,
      rows: [],
      idat: zeroBomb(256 * 1024 * 1024),
    });
    const before = process.memoryUsage().arrayBuffers;
    const started = performance.now();

    expect(() => decodePng(bomb)).toThrow('holds more image data than its 272-byte header size');
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('should refuse image data that stops before the last row', () => {
    expect(() => decodePng(png({ width: 2, height: 2, depth: 8, colorType: 0, rows: [[0, 1, 2]] }))).toThrow(
      'The PNG ends before its last row.',
    );
  });

  it('should refuse a corrupt zlib stream as a PngError', () => {
    expect(() =>
      decodePng(
        png({
          width: 1,
          height: 1,
          depth: 8,
          colorType: 0,
          rows: [],
          idat: new Uint8Array([0x78, 0x01, 0xff, 0xff]),
        }),
      ),
    ).toThrow(PngError);
  });

  it('should decode an image whose IDAT spans many inflate slices', () => {
    const width = 64;
    const height = 48;
    // A linear congruential sequence, so the rows barely compress and the IDAT is several slices long.
    let seed = 7;
    const texel = (): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >> 16) & 0xff;
    };
    const rows = Array.from({ length: height }, () => [0, ...Array.from({ length: width * 4 }, texel)]);
    const bytes = png({ width, height, depth: 8, colorType: 6, rows });
    const decoded = decodePng(bytes);

    expect(bytes.length).toBeGreaterThan(4 * 1024);
    expect([...decoded.texels]).toEqual(rows.flatMap((row) => row.slice(1)));
  });
});

describe('loadTexture with a PNG', () => {
  const declaration = {
    name: 'albedo',
    file: 'albedo.png',
    filter: 'linear',
    address: 'repeat',
    line: 3,
  } as const;

  it('should refuse a header whose texels exceed the artifact budget before inflating', () => {
    // 2048 x 2048 RGBA is 16 MiB; the IDAT is not even zlib, so only the header check can answer.
    const bytes = png({
      width: 2048,
      height: 2048,
      depth: 8,
      colorType: 6,
      rows: [],
      idat: new Uint8Array(8),
    });

    expect(loadTexture({ ...declaration, format: 'rgba8unorm' }, bytes)).toEqual({
      problem: {
        code: 'RESOURCE_LIMIT',
        message:
          'Texture "albedo" is 2048 x 2048 texels, at least 16777216 texel bytes; an artifact holds at most 4194304.',
      },
    });
  });

  it('should refuse a decompression bomb at the texture line as SHADER_INVALID', () => {
    const bomb = png({
      width: 16,
      height: 16,
      depth: 8,
      colorType: 0,
      rows: [],
      idat: zeroBomb(256 * 1024 * 1024),
    });
    const result = loadTexture(declaration, bomb);

    expect(result).toMatchObject({ problem: { code: 'SHADER_INVALID' } });
    expect('problem' in result && result.problem.message).toContain('Texture "albedo"');
  });

  it('should still load a valid grey PNG as r8unorm', () => {
    const result = loadTexture(
      declaration,
      png({
        width: 2,
        height: 1,
        depth: 8,
        colorType: 0,
        rows: [[0, 7, 9]],
      }),
    );

    expect(result).toMatchObject({
      texture: { format: 'r8unorm', size: [2, 1, 1] },
    });
  });
});
