/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
/**
 * Pack resolution on circuits @tscircuit/core renders, so every footprint string is the one core emits (with its
 * polarity and family tokens), not one written by hand (owner R1, acceptance 2, 3, 4, 6 and 8).
 */
import { describe, expect, it } from 'vitest';

import { resolveModels } from '#model-resolver.js';
import type { ResolveModelsOptions, ResolverElement } from '#model-resolver.js';

const noFetch: typeof globalThis.fetch = async () => {
  throw new Error('pack assets load from disk in Node');
};
const offline: ResolveModelsOptions = { isAdmittedUrl: () => false, fetchAsset: noFetch };

type Part = { readonly element: string; readonly name: string } & Record<string, unknown>;

/** Renders parts on one board with core and resolves its models; answers each part's converter input. */
const renderParts = async (parts: readonly Part[]) => {
  const [{ RootCircuit }, { React }] = await Promise.all([import('#engine/core.js'), import('#engine/react.js')]);
  const circuit = new RootCircuit();
  circuit.add(
    React.createElement(
      'board',
      { width: '200mm', height: '200mm', routingDisabled: true },
      ...parts.map(({ element, ...props }, index) =>
        React.createElement(element, {
          key: props.name,
          pcbX: -90 + (index % 9) * 20,
          pcbY: -90 + Math.floor(index / 9) * 20,
          ...props,
        }),
      ),
    ),
  );
  await circuit.renderUntilSettled();
  const circuitJson = circuit.getCircuitJson() as ResolverElement[];
  const { input } = await resolveModels(circuitJson, offline);
  const sourceIds = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['name'], element['source_component_id']]),
  );
  const of = (elements: readonly ResolverElement[], name: string) => {
    const cad = elements.find(
      (element) => element.type === 'cad_component' && element['source_component_id'] === sourceIds.get(name),
    );
    if (!cad) {
      throw new Error(`No cad_component for ${name}`);
    }
    return cad;
  };
  return {
    /** The converter input of a part. */
    resolved: (name: string) => of(input, name),
    /** The pack entry a part's model names, or `undefined` for tscircuit's own body. */
    entry: (name: string) =>
      /^tau-models:kicad\/(?<name>.+)\.glb$/u.exec(String(of(input, name)['model_glb_url']))?.groups?.['name'],
    /** The turn the resolver added to the part's own rotation. */
    turn: (name: string) => {
      const before = of(circuitJson, name)['rotation'] as { z: number };
      const after = of(input, name)['rotation'] as { z: number };
      return (((after.z - before.z) % 360) + 360) % 360;
    },
    /** The footprint string core wrote for a part. */
    footprinter: (name: string) => of(circuitJson, name)['footprinter_string'],
  };
};

const capacitorSizes = ['0201', '0402', '0603', '0805', '1206', '1210', '1812'];

describe('pack models for circuits core renders', () => {
  it('resolves the parts core rewrites, by kind, name and pad fit (acceptance 2, 4 and 8)', async () => {
    const board = await renderParts([
      ...capacitorSizes.map((size) => ({
        element: 'capacitor',
        name: `C${size}`,
        footprint: size,
        capacitance: '1uF',
      })),
      { element: 'fuse', name: 'F1', footprint: '1206', currentRating: '1A' },
      { element: 'chip', name: 'Q1', footprint: 'sot89' },
      { element: 'chip', name: 'U1', footprint: 'dpak' },
      { element: 'chip', name: 'U2', footprint: 'd2pak' },
      { element: 'chip', name: 'D1', footprint: 'sma' },
      { element: 'chip', name: 'U3', footprint: 'qfn32_thermalpad' },
      // The gates: each would take another part's body on pads alone.
      { element: 'resistor', name: 'R1', footprint: 'res1210', resistance: '1k' },
      { element: 'chip', name: 'J1', footprint: 'pinrow3' },
      { element: 'chip', name: 'C2', footprint: 'cap1812' },
      { element: 'chip', name: 'J2', footprint: 'radial' },
    ]);

    for (const size of capacitorSizes) {
      // Core writes `cap<size>_nonpolarized`; the parser reads the size whatever tokens follow.
      expect(board.footprinter(`C${size}`)).toMatch(new RegExp(`^cap${size}_nonpolarized`, 'u'));
      expect(board.entry(`C${size}`), size).toMatch(new RegExp(`^Capacitor_SMD/C_${size}_\\d{4}Metric$`, 'u'));
    }
    expect(board.entry('F1')).toBe('Fuse/Fuse_1206_3216Metric');
    expect(board.entry('Q1')).toBe('Package_TO_SOT_SMD/SOT-89-3');
    expect(board.entry('U1')).toBe('Package_TO_SOT_SMD/TO-252-2');
    expect(board.entry('U2')).toBe('Package_TO_SOT_SMD/TO-263-2');
    expect(board.footprinter('D1')).toMatch(/^sma_nonpolarized/u);
    expect(board.entry('D1')).toBe('Diode_SMD/D_SMA');
    // Footprinter's thermal pad has no pin number and pairs with KiCad's exposed pad.
    expect(board.entry('U3')).toBe('Package_DFN_QFN/QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm');
    expect(board.entry('R1')).toBe('Resistor_SMD/R_1210_3225Metric');
    expect(board.entry('J1')).toBe('Connector_PinHeader_2.54mm/PinHeader_1x03_P2.54mm_Vertical');
    expect(board.entry('C2')).toBe('Capacitor_SMD/C_1812_4532Metric');
    expect(board.entry('J2') ?? '').not.toMatch(/^TerminalBlock_/u);
  }, 60_000);

  // Footprinter defaults whose land pattern is not the KiCad part's keep tscircuit's own body (ruling Q2 A).
  it('keeps the built-in body where the pads do not fit or the body differs (acceptance 3)', async () => {
    const refused = [
      'tssop16',
      'msop8',
      'tqfp32',
      'axial',
      'pinrow4_female',
      'pinrow4_p2mm',
      'soic16_w7.5mm',
      'dip28_w15.24mm',
    ];
    const board = await renderParts(
      refused.map((footprint, index) => ({ element: 'chip', name: `U${index}`, footprint })),
    );

    for (const [index, footprint] of refused.entries()) {
      expect(board.entry(`U${index}`), footprint).toBeUndefined();
      expect(board.resolved(`U${index}`)['footprinter_string'], footprint).toBe(board.footprinter(`U${index}`));
    }
  }, 60_000);

  it('resolves a turned, a skewed and a bottom-layer part as the unturned top-layer part (acceptance 6)', async () => {
    const placements = [
      {},
      { pcbRotation: 90 },
      { pcbRotation: 45 },
      { layer: 'bottom' },
      { layer: 'bottom', pcbRotation: 90 },
    ];
    const footprints = ['sot23', 'pinrow4', 'soic8', 'sma'];
    const board = await renderParts(
      footprints.flatMap((footprint) =>
        placements.map((placement, index) => ({
          element: 'chip',
          name: `${footprint}_${index}`,
          footprint,
          ...placement,
        })),
      ),
    );

    for (const footprint of footprints) {
      const [first] = placements.map((_, index) => ({
        entry: board.entry(`${footprint}_${index}`),
        turn: board.turn(`${footprint}_${index}`),
      }));
      expect(first?.entry, footprint).toBeDefined();
      for (const index of placements.keys()) {
        expect(
          { entry: board.entry(`${footprint}_${index}`), turn: board.turn(`${footprint}_${index}`) },
          `${footprint} ${JSON.stringify(placements[index])}`,
        ).toEqual(first);
      }
    }
    // A KiCad header runs along Y; footprinter's along X.
    expect(board.turn('pinrow4_0')).toBe(90);
  }, 60_000);

  // Footprinter's parser keeps a string's polarity only where its function declares one: `electrolytic` declares
  // none, so its polarity is unknown and both capacitor kinds are tried (lane R4 finding).
  it('reads a capacitor polarity three ways from the parser', async () => {
    const board = await renderParts([
      { element: 'capacitor', name: 'CP1', footprint: 'electrolytic_p2mm', capacitance: '10uF', polarized: true },
      { element: 'capacitor', name: 'C1', footprint: 'electrolytic_p2mm', capacitance: '10uF' },
      { element: 'capacitor', name: 'C2', footprint: 'cap1206', capacitance: '10uF' },
    ]);

    expect(board.entry('CP1')).toBe('Capacitor_THT/CP_Radial_D5.0mm_P2.00mm');
    expect(board.entry('C1') ?? '').not.toMatch(/\/CP_/u);
    expect(board.entry('C2')).toBe('Capacitor_SMD/C_1206_3216Metric');
  }, 60_000);

  // Owner R5: the wrong-kind built-ins authors meet most take pack models, by kind, name and pad fit.
  it('gives ceramic discs, axial resistors, MELF, 5050, tantalum and TO-92 parts their pack models (R5)', async () => {
    const board = await renderParts([
      { element: 'capacitor', name: 'C1', footprint: 'radial', capacitance: '100nF' },
      { element: 'capacitor', name: 'C2', footprint: 'radial_p2.5mm', capacitance: '100nF' },
      { element: 'capacitor', name: 'C3', footprint: 'radial', capacitance: '100uF', polarized: true },
      { element: 'capacitor', name: 'C4', footprint: 'electrolytic_p5mm_d10mm', capacitance: '100uF', polarized: true },
      { element: 'capacitor', name: 'C5', footprint: 'cap1206_polarized', capacitance: '10uF', polarized: true },
      { element: 'resistor', name: 'R1', footprint: 'axial', resistance: '1k' },
      { element: 'diode', name: 'D1', footprint: 'melf' },
      { element: 'led', name: 'L1', footprint: 'led5050', color: 'red' },
      { element: 'chip', name: 'Q1', footprint: 'to92' },
    ]);

    expect(board.entry('C1')).toBe('Capacitor_THT/C_Disc_D5.0mm_W2.5mm_P5.00mm');
    expect(board.entry('C2')).toBe('Capacitor_THT/C_Disc_D5.0mm_W2.5mm_P2.50mm');
    expect(board.entry('C3')).toBe('Capacitor_THT/CP_Radial_D10.0mm_P5.00mm');
    expect(board.entry('C4')).toBe('Capacitor_THT/CP_Radial_D10.0mm_P5.00mm');
    expect(board.entry('C5')).toBe('Capacitor_Tantalum_SMD/CP_EIA-3216-18_Kemet-A');
    expect(board.entry('R1')).toBe('Resistor_THT/R_Axial_DIN0207_L6.3mm_D2.5mm_P2.54mm_Vertical');
    expect(board.entry('D1')).toBe('Diode_SMD/D_MELF');
    expect(board.entry('L1')).toBe('LED_SMD/LED_RGB_5050-6');
    expect(board.entry('Q1')).toBe('Package_TO_SOT_THT/TO-92');
  }, 60_000);
});
