/* oxlint-disable no-bitwise -- PNG's CRC-32 and Adler-32 are defined over bit shifts and XOR. */
/**
 * Ambient visibility inside a round bore: the geometric term the board bakes into the glTF occlusion channel of a
 * plated barrel's wall.
 *
 * A point on the wall of a round bore of diameter `D`, at depth `z` below an open mouth, sees out of the bore through
 * a share of its hemisphere that depends only on `s = z / D`. Weighted by the cosine to the wall's normal, that share
 * is the fraction of uniform ambient light reaching the point: the definition of glTF's `occlusionTexture`, which a
 * viewer multiplies into indirect light only. It is visibility computed from the dimensions the kernel meshes, not a
 * colour: base colour, metallic and roughness of the plating stay the finish's.
 *
 * A ray from the wall at azimuth `φ` off the inward normal crosses a chord `D cos φ` and leaves through the mouth when
 * its elevation `θ` satisfies `tan θ ≥ s / cos φ`. Integrating `cos` to the normal over those directions gives
 *
 * ```text
 * V(s) = (1/π) ∫ from −π/2 to π/2 of cos φ · [ (π/2 − atan t) / 2 − t / (2 (1 + t²)) ] dφ,   t = s / cos φ
 * ```
 *
 * with `V(0) = 0.5` (half the hemisphere is the opposite wall) falling to 0.061 one diameter down. A through bore adds
 * the same function of the distance to its other mouth: the two sets of escaping directions are disjoint.
 *
 * Limits: scalar visibility is exact for a diffuse wall and an upper bound for a glossy one, whose mirror direction
 * points further into the bore; direct light is not occluded, as glTF defines the channel.
 */

/**
 * Simpson's rule intervals over `φ`: within 5e-5 of the exact integral at every depth, under 1/80 of an 8-bit step. The integrand vanishes at both
 * ends (`cos φ` is 0 there and the bracket stays finite), so they need no sample.
 */
const quadratureIntervals = 64;

/**
 * The cosine-weighted share of the hemisphere of a point on a round bore's wall that leaves through one mouth.
 * @param depth - The point's depth below the mouth over the bore's diameter, `z / D`; 0 or more.
 * @returns The visibility, 0.5 at the mouth and falling toward 0 with depth.
 * @public
 */
export const boreVisibility = (depth: number): number => {
  const s = Math.max(0, depth);
  const step = Math.PI / quadratureIntervals;
  let sum = 0;
  for (let sample = 1; sample < quadratureIntervals; sample++) {
    const cos = Math.cos(-Math.PI / 2 + sample * step);
    const t = s / cos;
    sum += (sample % 2 === 1 ? 4 : 2) * cos * ((Math.PI / 2 - Math.atan(t)) / 2 - t / (2 * (1 + t * t)));
  }
  return (sum * step) / 3 / Math.PI;
};

/**
 * The depth at which {@link boreVisibility} falls to a value, by bisection (it decreases monotonically).
 * @param visibility - The visibility, in (0, 0.5].
 * @returns `z / D`; 0 at 0.5 or more, {@link boreOcclusionDepth} at or below the value there.
 * @public
 */
export const boreDepthOf = (visibility: number): number => {
  // A mouth sees half its hemisphere out: the most one mouth gives.
  if (visibility >= 0.5) {
    return 0;
  }
  let [low, high] = [0, boreOcclusionDepth];
  if (visibility <= boreVisibility(high)) {
    return high;
  }
  for (let step = 0; step < 40; step++) {
    const middle = (low + high) / 2;
    if (boreVisibility(middle) > visibility) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
};

/** Texels along each side of the occlusion lookup. @public */
export const boreOcclusionSize = 64;

/**
 * The depth, in bore diameters, at the far edge of the lookup: visibility there is 0.002, under one 8-bit step, so
 * a deeper point reads it with no visible error. @public
 */
export const boreOcclusionDepth = 4;

/**
 * The texture coordinate of a depth along one axis of the lookup. Texel `i` holds the value at depth
 * `i / (size − 1) × 4` diameters, and a coordinate addresses texel centres, so the mouth (depth 0) and the far edge
 * (4 diameters) read their own texels exactly under linear filtering rather than a half texel in.
 *
 * The coordinate stays linear in depth past the far edge, where the sampler's clamp to edge reads the last texel: a
 * wall is two rings of vertices the renderer interpolates between, so clamping at a vertex would compress a deeper
 * wall's every point onto a shallower depth.
 * @param depth - `z / D`, 0 or more; infinite for a closed mouth, which reads the far edge.
 * @returns The coordinate: in (0, 1) to the far edge, past 1 beyond it.
 * @public
 */
export const boreOcclusionCoordinate = (depth: number): number => {
  const share = Number.isFinite(depth) ? Math.max(0, depth / boreOcclusionDepth) : 1;
  return (0.5 + share * (boreOcclusionSize - 1)) / boreOcclusionSize;
};

/**
 * The lookup's texels, row by row: texel `(column u, row v)` is the visibility of a wall point `u` texels deep below
 * one mouth and `v` below the other, `min(1, V(depth u) + V(depth v))`, in 8 bits, linear (glTF reads occlusion from
 * the red channel without a transfer function).
 * @returns `size × size` bytes.
 * @public
 */
export const boreOcclusionTexels = (): Uint8Array<ArrayBuffer> => {
  const size = boreOcclusionSize;
  const along = Array.from({ length: size }, (_, index) => boreVisibility((index / (size - 1)) * boreOcclusionDepth));
  const texels = new Uint8Array(size * size);
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      texels[row * size + column] = Math.round(Math.min(1, along[column]! + along[row]!) * 255);
    }
  }
  return texels;
};

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) {
    crc = (crc & 1) === 0 ? crc >>> 1 : 0xed_b8_83_20 ^ (crc >>> 1);
  }
  return crc >>> 0;
});

const crc32 = (bytes: Uint8Array<ArrayBuffer>): number => {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

const adler32 = (bytes: Uint8Array<ArrayBuffer>): number => {
  let [a, b] = [1, 0];
  for (const byte of bytes) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  return ((b << 16) | a) >>> 0;
};

/**
 * Encode 8-bit greyscale texels as a PNG. The zlib stream uses stored (uncompressed) deflate blocks: the lookup is
 * 4 KiB, so compression is not worth a dependency in the board's chunk.
 * @param width - Texels per row.
 * @param height - Rows.
 * @param texels - `width × height` bytes, row by row from the top.
 * @returns The PNG file.
 * @public
 */
export const encodeGreyPng = (
  width: number,
  height: number,
  texels: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> => {
  // Each row starts with filter type 0 (none).
  const raw = new Uint8Array((width + 1) * height);
  for (let row = 0; row < height; row++) {
    raw.set(texels.subarray(row * width, (row + 1) * width), row * (width + 1) + 1);
  }
  const blockSize = 65_535;
  const blocks = Math.max(1, Math.ceil(raw.length / blockSize));
  const zlib = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  // CMF: deflate with a 32 KiB window; FLG makes the header a multiple of 31.
  zlib.set([0x78, 0x01]);
  let offset = 2;
  for (let block = 0; block < blocks; block++) {
    const chunk = raw.subarray(block * blockSize, (block + 1) * blockSize);
    const { length } = chunk;
    zlib.set(
      [block === blocks - 1 ? 1 : 0, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff],
      offset,
    );
    zlib.set(chunk, offset + 5);
    offset += 5 + length;
  }
  new DataView(zlib.buffer).setUint32(offset, adler32(raw));

  const chunks: Array<[string, Uint8Array<ArrayBuffer>]> = [
    [
      'IHDR',
      (() => {
        const header = new Uint8Array(13);
        const view = new DataView(header.buffer);
        view.setUint32(0, width);
        view.setUint32(4, height);
        // Bit depth 8, colour type 0 (greyscale), deflate, adaptive filtering, no interlace.
        header.set([8, 0, 0, 0, 0], 8);
        return header;
      })(),
    ],
    ['IDAT', zlib],
    ['IEND', new Uint8Array()],
  ];
  const size = 8 + chunks.reduce((total, [, data]) => total + 12 + data.length, 0);
  const png = new Uint8Array(size);
  const view = new DataView(png.buffer);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    const typed = new Uint8Array(4 + data.length);
    typed.set([...type].map((character) => character.codePointAt(0)!));
    typed.set(data, 4);
    png.set(typed, at + 4);
    view.setUint32(at + 8 + data.length, crc32(typed));
    at += 12 + data.length;
  }
  return png;
};

/**
 * The visibility lookup as a 64 × 64 greyscale PNG, for a plated barrel's `occlusionTexture`.
 * @returns The PNG file.
 * @public
 */
export const boreOcclusionPng = (): Uint8Array<ArrayBuffer> =>
  encodeGreyPng(boreOcclusionSize, boreOcclusionSize, boreOcclusionTexels());
