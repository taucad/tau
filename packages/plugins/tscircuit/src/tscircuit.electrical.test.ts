// @vitest-environment node

/**
 * The board GLB's part and electrical metadata (electronics viewer charter W2), read back from the final bytes through
 * the public document API: `TAU_cad_topology` gives every designator and the board one component, `TAU_electrical`
 * carries the board's document bound to the board node, both validate against the file, the ids survive a rebuild and
 * a reordered source, and a reader that knows neither extension loads the same geometry (I3).
 */

import { createHash } from 'node:crypto';

import { WebIO } from '@gltf-transform/core';
import { esbuildBundler } from '@taucad/esbuild';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as ElectricalModel from '#engine/electrical-model.js';
import { readElectricalGlb } from '#fixtures/electrical-glb.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

const parts = [
  `<resistor name="R1" resistance="1k" footprint="0402" pcbX={-8} pcbY={4} />`,
  `<resistor name="R2" resistance="10k" footprint="0402" pcbX={-8} pcbY={-4} layer="bottom" />`,
  `<led name="LED1" footprint="0603" pcbX={0} pcbY={6} />`,
  `<chip name="U1" footprint="soic8" pcbX={6} pcbY={0} manufacturerPartNumber="NE555" />`,
  `<net name="VCC" />`,
  `<trace from=".R1 > .pin1" to="net.VCC" />`,
  `<trace from=".R2 > .pin2" to="net.VCC" />`,
  `<trace from=".R1 > .pin2" to=".LED1 > .anode" />`,
  `<trace from=".LED1 > .cathode" to=".U1 > .pin1" />`,
];

const boardOf = (children: readonly string[]) => `
  export default () => (
    <board width="30mm" height="20mm">
      ${children.join('\n      ')}
    </board>
  );
`;

/** Whether the next metadata check reports a problem, to exercise the fail-soft path. */
/** The JSON chunk of a GLB. */
const glbJson = (glb: Uint8Array<ArrayBuffer>): { extensionsUsed?: string[]; extensionsRequired?: string[] } =>
  JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer).getUint32(12, true)))) as {
    extensionsUsed?: string[];
    extensionsRequired?: string[];
  };

const failCheck = vi.hoisted(() => ({ next: false }));
vi.mock('#engine/electrical-model.js', async (importOriginal) => {
  const original = await importOriginal<typeof ElectricalModel>();
  return {
    ...original,
    glbMetadataIssues: (...input: Parameters<typeof original.glbMetadataIssues>) =>
      failCheck.next ? ['forced by the test'] : original.glbMetadataIssues(...input),
  };
});

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});

const createRuntime = () =>
  defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel({ parts: 'local' })],
    bundlers: [esbuildBundler()],
  });

type Client = ReturnType<typeof createTestRuntimeClient<ReturnType<typeof createRuntime>>>;
const clients = new Set<Client>();

const renderBoard = async (source: string) => {
  const client = createTestRuntimeClient({ runtime: createRuntime(), files: { 'main.tsx': source } });
  clients.add(client);
  const document = client.open({ source: { path: 'main.tsx' }, watch: false });
  const view = document.view('board');
  const outcome = await view.rendering();
  view.close();
  document.close();
  if (outcome.superseded || !outcome.rendering.success) {
    throw new Error('The board did not render.');
  }
  const artifact = asKnownArtifact(outcome.rendering.artifact);
  if (artifact?.mimeType !== 'model/gltf-binary') {
    throw new TypeError(`Expected a GLB, got ${String(artifact?.mimeType)}.`);
  }
  return { glb: artifact.content, issues: outcome.rendering.issues };
};

beforeAll(() => {
  vi.stubGlobal('fetch', fetchGuard);
});

afterEach(async () => {
  failCheck.next = false;
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
  expect(fetchGuard).not.toHaveBeenCalled();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('board GLB metadata', () => {
  it('should give every designator and the board a component and validate both payloads on the final bytes', async () => {
    const { glb, issues } = await renderBoard(boardOf(parts));
    const read = await readElectricalGlb(glb);

    expect(read.issues).toEqual([]);
    expect(issues.filter((issue) => issue.message.includes('metadata'))).toEqual([]);
    expect(read.topology?.components.map(({ id, name }) => [id, name])).toEqual([
      ['component:board', 'Board'],
      ['component:led1', 'LED1'],
      ['component:r1', 'R1'],
      ['component:r2', 'R2'],
      ['component:u1', 'U1'],
    ]);
    // Every component has geometry; U1's marking joins its body.
    for (const component of read.topology?.components ?? []) {
      expect(component.primitiveRefs?.length, component.id).toBeGreaterThan(0);
    }
    expect(read.electrical?.components.map(({ id }) => id)).toEqual([
      'component:led1',
      'component:r1',
      'component:r2',
      'component:u1',
    ]);
    expect(read.electrical?.components.find(({ refdes }) => refdes === 'R2')?.side).toBe('bottom');
    const netOfPad = (pad: string) => read.electrical?.pads.find(({ id }) => String(id) === pad)?.net;
    expect(netOfPad('pad:r1.1')).toBe('net:VCC');
    expect(netOfPad('pad:r2.2')).toBe('net:VCC');
    expect(read.boardRoles).toEqual(
      expect.arrayContaining(['core', 'finish/top', 'mask/top', 'silkscreen/top', 'mask/bottom']),
    );
  }, 60_000);

  it('should keep the same ids across two builds and a source with its elements reordered', async () => {
    const glbOf = async (children: readonly string[]) => {
      const { glb } = await renderBoard(boardOf(children));
      return readElectricalGlb(glb);
    };
    const first = await glbOf(parts);
    const second = await glbOf(parts);
    const reordered = await glbOf(parts.toReversed());
    const identity = ({ topology, electrical }: typeof first) => ({
      components: topology?.components.map(({ id, name }) => [id, name]),
      pads: electrical?.pads.map(({ id, component, net }) => [id, component, net]),
      nets: electrical?.nets.filter(({ id }) => !id.startsWith('net:~')),
    });

    expect(second.text).toBe(first.text);
    expect(identity(reordered)).toEqual(identity(first));
  }, 90_000);

  it('should load in a reader that knows no Tau extension, with the same geometry (I3)', async () => {
    const { glb } = await renderBoard(boardOf(parts));
    const json = glbJson(glb);
    expect(json.extensionsUsed).toEqual(expect.arrayContaining(['TAU_cad_topology', 'TAU_electrical']));
    expect(json.extensionsRequired ?? []).not.toEqual(expect.arrayContaining(['TAU_cad_topology']));
    expect(json.extensionsRequired ?? []).not.toEqual(expect.arrayContaining(['TAU_electrical']));

    const plain = await new WebIO().readBinary(glb);
    failCheck.next = true;
    const failed = await renderBoard(boardOf(parts));
    const without = await new WebIO().readBinary(failed.glb);
    const arrays = (document: typeof plain) =>
      document
        .getRoot()
        .listAccessors()
        .map((accessor) => [...(accessor.getArray() ?? [])]);
    expect(plain.getRoot().listNodes()).toHaveLength(without.getRoot().listNodes().length);
    expect(arrays(plain)).toEqual(arrays(without));
  }, 90_000);

  it('should ship the board without its metadata and warn when the written metadata fails its check', async () => {
    failCheck.next = true;
    const { glb, issues } = await renderBoard(boardOf(parts));
    const read = await readElectricalGlb(glb);

    expect(read.topology).toBeUndefined();
    expect(read.electrical).toBeUndefined();
    const json = glbJson(glb);
    expect(json.extensionsUsed ?? []).not.toContain('TAU_cad_topology');
    expect(json.extensionsUsed ?? []).not.toContain('TAU_electrical');
    const warning = issues.find(
      ({ details }) =>
        typeof details === 'object' && details !== null && Reflect.get(details, 'kind') === 'electrical-metadata',
    );
    expect(warning?.severity).toBe('warning');
    expect(warning?.details).toMatchObject({ producer: 'tscircuit' });
  }, 60_000);
});

describe('PCB view metadata (electronics viewer charter W3)', () => {
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

  it('should carry the same document as the board GLB from the same evaluation, on both sides (I5)', async () => {
    const client = createTestRuntimeClient({ runtime: createRuntime(), files: { 'main.tsx': boardOf(parts) } });
    clients.add(client);
    const document = client.open({ source: { path: 'main.tsx' }, watch: false });
    const contentOf = async (view: ReturnType<typeof document.view>) => {
      const outcome = await view.rendering();
      view.close();
      if (outcome.superseded || !outcome.rendering.success) {
        throw new Error('The view did not render.');
      }
      return { artifact: asKnownArtifact(outcome.rendering.artifact), issues: outcome.rendering.issues };
    };
    const board = await contentOf(document.view('board'));
    const top = await contentOf(document.view('pcb'));
    const bottom = await contentOf(document.view('pcb', { options: { side: 'bottom' } }));
    document.close();
    if (board.artifact?.mimeType !== 'model/gltf-binary') {
      throw new TypeError('Expected a GLB.');
    }
    const { text } = await readElectricalGlb(board.artifact.content);
    expect(text).toBeDefined();

    for (const [side, { artifact, issues }] of [
      ['top', top],
      ['bottom', bottom],
    ] as const) {
      if (artifact?.mimeType !== 'image/svg+xml') {
        throw new TypeError('Expected an SVG.');
      }
      const block = /<metadata data-tau-electrical="application\/json">([^<]*)<\/metadata>/u.exec(
        artifact.content,
      )?.[1];
      expect(sha256(block ?? ''), side).toBe(sha256(text!));
      expect(artifact.content.slice(0, artifact.content.indexOf('>'))).toContain(` data-tau-side="${side}" `);
      expect(issues.filter(({ message }) => message.includes('metadata'))).toEqual([]);
    }
  }, 90_000);
});
