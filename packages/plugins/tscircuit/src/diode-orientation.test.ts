// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */

/**
 * Diode and LED pack models orient by the netlist's cathode (owner R2, ruling Q1 A): KiCad puts a diode's band and an
 * LED's cathode marking at pad 1, while core makes pin 1 of a `<diode>` or `<led>` its anode. Boards render through
 * the kernel, so footprint strings and port hints are the ones core writes, and the band is measured in the exported
 * GLB.
 */

import type { Node as GltfNode } from '@gltf-transform/core';
import { createNodeIo } from '@taucad/geometry-core';
import { esbuildBundler } from '@taucad/esbuild';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { isRecordObject } from '@taucad/runtime/kernel';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveModels } from '#model-resolver.js';
import type { ResolverElement } from '#model-resolver.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});
const noFetch: typeof globalThis.fetch = async () => {
  throw new Error('pack assets load from disk in Node');
};

/**
 * Every case on one board, a row each: footprinter diodes and an LED (role hints), a `<chip>` and a `kicad:` diode
 * (no role hints), and polarised capacitors (hinted, but paired by number).
 */
const board = `
  export default () => (
    <board width="40mm" height="50mm" routingDisabled>
      <diode name="D1" footprint="sod123" pcbY={20} />
      <diode name="D2" footprint="sma" pcbY={14} />
      <diode name="D3" footprint="minimelf" pcbY={8} />
      <diode name="D5" footprint="melf" pcbX={12} pcbY={8} />
      <led name="L1" color="red" footprint="0603" pcbY={3} />
      <chip name="U1" footprint="sod123" pcbY={-2} />
      <diode name="D4" footprint="kicad:Diode_SMD/D_SOD-123" pcbY={-7} />
      <capacitor name="C1" capacitance="10uF" polarized footprint="kicad:Capacitor_SMD/CP_Elec_6.3x5.4" pcbY={-14} />
      <capacitor name="C2" capacitance="10uF" polarized footprint="radial_p2mm" pcbX={10} pcbY={-14} />
    </board>
  );
`;

type Rendered = { readonly glb: Uint8Array<ArrayBuffer>; readonly circuitJson: ResolverElement[] };

const renderBoard = async (): Promise<Rendered> => {
  const runtime = defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel({ parts: 'local' })],
    bundlers: [esbuildBundler()],
  });
  const client = createTestRuntimeClient({ runtime, files: { 'main.tsx': board } });
  const document = client.open({ source: { path: 'main.tsx' }, watch: false });
  try {
    const view = document.view('board');
    const outcome = await view.rendering();
    view.close();
    const artifact =
      !outcome.superseded && outcome.rendering.success ? asKnownArtifact(outcome.rendering.artifact) : undefined;
    if (artifact?.mimeType !== 'model/gltf-binary') {
      throw new TypeError('Board view did not return a GLB artifact.');
    }
    const exported = await document.export('circuit');
    if (!exported.success) {
      throw new Error(exported.issues.map((issue) => issue.message).join('; '));
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(exported.files[0].bytes));
    if (!Array.isArray(parsed) || !parsed.every((element) => isRecordObject(element))) {
      throw new TypeError('Circuit JSON export is not an element array.');
    }
    return { glb: artifact.content, circuitJson: parsed as ResolverElement[] };
  } finally {
    document.close();
    await client.shutdown();
  }
};

/** A part's pads on the board (mm), with the pin number and hints of each pad's port. */
const padsOf = (circuitJson: readonly ResolverElement[], name: string) => {
  const byId = (type: string, key: string) =>
    new Map(circuitJson.filter((element) => element.type === type).map((element) => [element[key], element]));
  const sources = circuitJson.filter((element) => element.type === 'source_component');
  const sourceId = sources.find((element) => element['name'] === name)?.['source_component_id'];
  const pcbComponent = circuitJson.find(
    (element) => element.type === 'pcb_component' && element['source_component_id'] === sourceId,
  );
  const pcbPorts = byId('pcb_port', 'pcb_port_id');
  const sourcePorts = byId('source_port', 'source_port_id');
  return circuitJson
    .filter(
      (element) => element.type === 'pcb_smtpad' && element['pcb_component_id'] === pcbComponent?.['pcb_component_id'],
    )
    .map((pad) => {
      const port = sourcePorts.get(pcbPorts.get(pad['pcb_port_id'])?.['source_port_id']);
      return {
        x: pad['x'] as number,
        pin: port?.['pin_number'] as number | undefined,
        hints: (port?.['port_hints'] ?? []) as string[],
      };
    });
};

/**
 * The band of a part's model: of the materials under its GLB node, the one narrowest along the board's X axis (the
 * diodes here lie along X), as a span of board X in millimetres. The GLB is Y-up metres with X opposite to board X.
 */
const bandOf = async (glb: Uint8Array<ArrayBuffer>, name: string): Promise<{ min: number; max: number }> => {
  const io = await createNodeIo();
  const document = await io.readBinary(glb);
  const node = document
    .getRoot()
    .listNodes()
    .find((candidate) => candidate.getName() === name);
  expect(node, name).toBeDefined();
  const spans = new Map<string, { min: number; max: number }>();
  const visit = (current: GltfNode) => {
    const matrix = current.getWorldMatrix();
    for (const primitive of current.getMesh()?.listPrimitives() ?? []) {
      const positions = primitive.getAttribute('POSITION');
      const key = primitive.getMaterial()?.getName() ?? '';
      const span = spans.get(key) ?? { min: Infinity, max: -Infinity };
      for (let index = 0; index < (positions?.getCount() ?? 0); index++) {
        const [x = 0, y = 0, z = 0] = positions!.getElement(index, [0, 0, 0]);
        const boardX = -(matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) * 1000;
        span.min = Math.min(span.min, boardX);
        span.max = Math.max(span.max, boardX);
      }
      spans.set(key, span);
    }
    for (const child of current.listChildren()) {
      visit(child);
    }
  };
  visit(node!);
  const [band] = [...spans.values()].toSorted((a, b) => a.max - a.min - (b.max - b.min));
  return band!;
};

/** Whether a band lies over a pad: on its side of the part's centre, and nearer it than any other pad. */
const expectBandOver = (
  { band, pads, pad }: { band: { min: number; max: number }; pads: ReadonlyArray<{ x: number }>; pad?: { x: number } },
  label: string,
) => {
  expect(pad, label).toBeDefined();
  const centre = (Math.min(...pads.map((each) => each.x)) + Math.max(...pads.map((each) => each.x))) / 2;
  const middle = (band.min + band.max) / 2;
  if (pad!.x < centre) {
    expect(band.max, label).toBeLessThan(centre);
  } else {
    expect(band.min, label).toBeGreaterThan(centre);
  }
  for (const other of pads) {
    expect(Math.abs(middle - pad!.x), label).toBeLessThanOrEqual(Math.abs(middle - other.x));
  }
};

/** Each part's pack entry and the turn the resolver adds to its rotation. */
const resolvedTurns = async (circuitJson: ResolverElement[], names: readonly string[]) => {
  const { input } = await resolveModels(circuitJson, { isAdmittedUrl: () => false, fetchAsset: noFetch });
  const sourceIds = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['name'], element['source_component_id']]),
  );
  const cadOf = (elements: readonly ResolverElement[], name: string) =>
    elements.find(
      (element) => element.type === 'cad_component' && element['source_component_id'] === sourceIds.get(name),
    );
  return Object.fromEntries(
    names.map((name) => {
      const before = (cadOf(circuitJson, name)?.['rotation'] as { z?: number } | undefined)?.z ?? 0;
      const after = cadOf(input, name);
      const turn = (((((after?.['rotation'] as { z?: number } | undefined)?.z ?? 0) - before) % 360) + 360) % 360;
      const entry = /^tau-models:kicad\/(?<name>.+)\.glb$/u.exec(String(after?.['model_glb_url']))?.groups?.['name'];
      return [name, { entry, turn }];
    }),
  );
};

/** The circuit with every port's `anode` and `cathode` hints exchanged. */
const swapRoles = (circuitJson: readonly ResolverElement[]): ResolverElement[] =>
  circuitJson.map((element) =>
    element.type === 'source_port' && Array.isArray(element['port_hints'])
      ? {
          ...element,
          port_hints: (element['port_hints'] as unknown[]).map((hint) =>
            hint === 'anode' ? 'cathode' : hint === 'cathode' ? 'anode' : hint,
          ),
        }
      : element,
  );

let rendered: Rendered;

beforeAll(async () => {
  vi.stubGlobal('fetch', fetchGuard);
  rendered = await renderBoard();
}, 120_000);

afterAll(() => {
  vi.unstubAllGlobals();
  expect(fetchGuard).not.toHaveBeenCalled();
});

describe('diode and LED orientation by port role', () => {
  // Acceptance 1.
  it.each([
    ['D1', 'Diode_SMD/D_SOD-123'],
    ['D2', 'Diode_SMD/D_SMA'],
    ['D3', 'Diode_SMD/D_MiniMELF'],
    ['D5', 'Diode_SMD/D_MELF'],
  ])('puts the band of %s (%s) over the pad of the port hinted cathode', async (name, entry) => {
    const { glb, circuitJson } = rendered;
    const turns = await resolvedTurns(circuitJson, [name]);
    expect(turns[name]?.entry).toBe(entry);
    const pads = padsOf(circuitJson, name);
    expect(pads).toHaveLength(2);
    const cathode = pads.find((pad) => pad.hints.includes('cathode'));
    // Core makes pin 1 the anode, so the band sits away from pad 1.
    expect(cathode?.pin).toBe(2);
    expectBandOver({ band: await bandOf(glb, name), pads, ...(cathode ? { pad: cathode } : {}) }, name);
  });

  // Acceptance 2.
  it('turns the models back when the circuit swaps its anode and cathode hints', async () => {
    const names = ['D1', 'D2', 'D3', 'D5', 'L1'];
    const hinted = await resolvedTurns(rendered.circuitJson, names);
    const swapped = await resolvedTurns(swapRoles(rendered.circuitJson), names);
    expect(hinted['L1']?.entry).toBe('LED_SMD/LED_0603_1608Metric');
    for (const name of names) {
      expect(hinted[name]?.entry, name).toBeDefined();
      expect(hinted[name]?.turn, name).toBe(180);
      expect(swapped[name], name).toEqual({ entry: hinted[name]?.entry, turn: 0 });
    }
  });

  // Acceptance 3.
  it('leaves a <chip> diode footprint and a kicad: diode by pin number', async () => {
    const { glb, circuitJson } = rendered;
    const turns = await resolvedTurns(circuitJson, ['U1', 'D4']);
    expect(turns).toEqual({
      U1: { entry: 'Diode_SMD/D_SOD-123', turn: 0 },
      D4: { entry: 'Diode_SMD/D_SOD-123', turn: 0 },
    });
    const bands = await Promise.all(['U1', 'D4'].map(async (name) => [name, await bandOf(glb, name)] as const));
    for (const [name, band] of bands) {
      const pads = padsOf(circuitJson, name);
      expect(
        pads.some((pad) => pad.hints.includes('cathode')),
        name,
      ).toBe(false);
      const pinOne = pads.find((pad) => pad.pin === 1);
      expectBandOver({ band, pads, ...(pinOne ? { pad: pinOne } : {}) }, name);
    }
  });

  // Acceptance 4. Core hints a polarised capacitor's negative pin `cathode` too; capacitors still pair by number.
  it('leaves polarised capacitors by pin number', async () => {
    const { circuitJson } = rendered;
    expect(padsOf(circuitJson, 'C1').find((pad) => pad.hints.includes('cathode'))?.pin).toBe(2);
    const hinted = await resolvedTurns(circuitJson, ['C1', 'C2']);
    expect(hinted).toEqual({
      C1: { entry: 'Capacitor_SMD/CP_Elec_6.3x5.4', turn: 0 },
      C2: { entry: 'Capacitor_THT/CP_Radial_D5.0mm_P2.00mm', turn: 0 },
    });
    expect(await resolvedTurns(swapRoles(circuitJson), ['C1', 'C2'])).toEqual(hinted);
  });
});
