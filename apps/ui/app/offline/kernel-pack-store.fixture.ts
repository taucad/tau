/**
 * The fixture files of the kernel pack store acceptance (`kernel-pack-store.browser.test.ts`), shared by the test and
 * the server its configuration runs (`kernel-pack-store.vitest.browser.config.ts`): each file's bytes follow from its
 * run, name and size alone, so the test computes the digests the server's bytes must match. Imports nothing.
 */

/** Where the acceptance server answers. */
export const fixtureBase = '/__kernel-packs';

/**
 * The bytes of one fixture file: a pattern seeded by the run and the name, so no two files of any run share a digest.
 *
 * @param run - The test run.
 * @param name - The file's name within the run.
 * @param size - Its length in bytes.
 * @returns The file's bytes.
 */
export const fixtureBytes = (run: string, name: string, size: number): Uint8Array<ArrayBuffer> => {
  let seed = 7;
  for (const character of `${run}/${name}`) {
    seed = (seed * 31 + (character.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    seed = (seed * 48_271) % 2_147_483_647;
    bytes[index] = seed % 256;
  }
  return bytes;
};

/**
 * The URL a fixture file is served at.
 *
 * @param run - The test run.
 * @param name - The file's name.
 * @param size - Its length in bytes.
 * @returns The root-relative URL.
 */
export const fixtureUrl = (run: string, name: string, size: number): string =>
  `${fixtureBase}/file?run=${encodeURIComponent(run)}&name=${encodeURIComponent(name)}&size=${String(size)}`;
