/**
 * Hardware bench kit (W20): loads the committed fixtures (`fixtures/`, gzipped tables, GLBs and X4 artifacts; see
 * `fixtures/manifest.json` for their provenance) in any WebGPU browser, from the Vite server that serves the bench.
 */

import type { ParametricArtifact } from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { FixtureSource } from '#bench/brep-gh/brep-gh-run.browser.test.js';

const gunzipIfNeeded = async (bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
  // A server may already have decoded the file (Content-Encoding); gzip starts with 1f 8b.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return bytes;
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

// Held apart from `new URL(…, import.meta.url)` so Vite serves the files as they are instead of globbing them as assets.
const here = import.meta.url;

const fetchFixture = async (file: string): Promise<Uint8Array<ArrayBuffer>> => {
  const response = await fetch(new URL(`fixtures/${file}`, here));
  if (!response.ok) {
    throw new Error(`Fixture ${file}: HTTP ${response.status}`);
  }
  return gunzipIfNeeded(new Uint8Array(await response.arrayBuffer()));
};

/** The committed fixtures, fetched next to this module. */
export const committedFixtures: FixtureSource = {
  table: async (id) => fetchFixture(`${id}.table.bin.gz`),
  glb: async (id) => fetchFixture(`${id}.glb.gz`),
  artifact: async (id) =>
    JSON.parse(new TextDecoder().decode(await fetchFixture(`x4-${id}.artifact.json.gz`))) as ParametricArtifact,
};

/**
 * The display's refresh interval: the median of 30 `requestAnimationFrame` intervals.
 *
 * @returns Milliseconds.
 */
export const measureDisplayInterval = async (): Promise<number> => {
  const stamps: number[] = [];
  await new Promise<void>((resolve) => {
    const tick = (time: number): void => {
      stamps.push(time);
      if (stamps.length > 30) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  const intervals = stamps.slice(1).map((time, index) => time - stamps[index]!);
  const sorted = intervals.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  // An even count takes the mean of the two middle intervals.
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
};
