/**
 * A kernel for the `brep-table` round trip (charter acceptance A17): a mesh `model` view first and a `brep` view of
 * `model/vnd.tau.brep-table` after it, as a BRep kernel lists them until gate GH (D24). The table is opaque bytes here:
 * the runtime admits the kind by media type and never reads the container.
 *
 * @internal
 */

import { defineKernelV2 as defineKernel } from '#types/runtime-kernel-v2.types.js';

/**
 * Deterministic table bytes of `length`: a `TFT1` prefix of version 1, then every byte value, so a lost, reordered or
 * re-encoded byte changes the content.
 *
 * @param length - The byte length, at least 16.
 * @returns The bytes.
 */
export const brepTableFixtureBytes = (length: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(length);
  bytes.set([0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0]);
  for (let index = 8; index < length; index++) {
    bytes[index] = (index * 131 + Math.floor(index / 256)) % 256;
  }
  return bytes;
};

/**
 * The table's length for an entry: its file name carries it (`table-4096.table`), so one fixture serves every size.
 *
 * @param entryPath - The entry file.
 * @returns The byte length, 16 when the name carries none.
 */
const tableLength = (entryPath: string): number => Number.parseInt(/(\d+)\.table$/u.exec(entryPath)?.[1] ?? '16', 10);

export const brepTableFixtureKernel = defineKernel({
  id: 'brep-table-fixture',
  extensions: ['table'],
  name: 'BrepTableFixtureKernel',
  version: '1.0.0',
  views: {
    model: { title: 'Model', mimeType: 'model/gltf-binary' },
    brep: { title: 'BRep', mimeType: 'model/vnd.tau.brep-table' },
  },
  exports: {},
  async initialize() {
    return {};
  },
  async resolve({ entryPath }) {
    return { resolved: [entryPath], unresolved: [] };
  },
  async describe() {
    const schema = {
      $schema: 'https://json-structure.org/meta/extended/v0/#',
      $id: 'urn:taucad:test:brep-table-fixture-parameters',
      $uses: ['JSONSchemaUnits'],
      name: 'BrepTableFixtureParameters',
      type: 'object',
    } as const;
    return { success: true, data: { parameters: { schema, defaults: {} } }, issues: [] };
  },
  async evaluate({ entryPath }) {
    return { handle: { length: tableLength(entryPath) }, views: ['model', 'brep'] as const };
  },
  async render({ handle, view }) {
    return {
      content: view === 'brep' ? brepTableFixtureBytes(handle.length) : new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
    };
  },
});

/**
 * The same kernel listing its table first: the default view must still be the mesh (D24), so the rule never rests on
 * the order a kernel lists its views in.
 */
export const brepTableFirstFixtureKernel = defineKernel({
  id: 'brep-table-first-fixture',
  extensions: ['table'],
  name: 'BrepTableFirstFixtureKernel',
  version: '1.0.0',
  views: {
    brep: { title: 'BRep', mimeType: 'model/vnd.tau.brep-table' },
    model: { title: 'Model', mimeType: 'model/gltf-binary' },
  },
  exports: {},
  async initialize() {
    return {};
  },
  async resolve({ entryPath }) {
    return { resolved: [entryPath], unresolved: [] };
  },
  async describe() {
    const schema = {
      $schema: 'https://json-structure.org/meta/extended/v0/#',
      $id: 'urn:taucad:test:brep-table-fixture-parameters',
      $uses: ['JSONSchemaUnits'],
      name: 'BrepTableFixtureParameters',
      type: 'object',
    } as const;
    return { success: true, data: { parameters: { schema, defaults: {} } }, issues: [] };
  },
  async evaluate({ entryPath }) {
    return { handle: { length: tableLength(entryPath) }, views: ['brep', 'model'] as const };
  },
  async render({ handle, view }) {
    return {
      content: view === 'brep' ? brepTableFixtureBytes(handle.length) : new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
    };
  },
});
