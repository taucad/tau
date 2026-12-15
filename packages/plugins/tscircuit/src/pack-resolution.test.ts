/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
/**
 * Pack resolution on circuits @tscircuit/core renders, so every footprint string is the one core emits (with its
 * polarity and family tokens), not one written by hand (owner R1, acceptance 2, 3, 4, 6 and 8).
 */
import { describe, expect, it } from 'vitest';

import { padOfElement } from '#engine/pack-resolver.js';
import { loadKicadPack, loadPackFootprint } from '#kicad-pack.js';
import { resolveModels } from '#model-resolver.js';
import type { ResolveModelsOptions, ResolverElement } from '#model-resolver.js';

const noFetch: typeof globalThis.fetch = async () => {
  throw new Error('pack assets load from disk in Node');
};
const offline: ResolveModelsOptions = { isAdmittedUrl: () => false, fetchAsset: noFetch };

type Part = { readonly element: string; readonly name: string } & Record<string, unknown>;

/** Renders parts on one board with core and resolves its models; answers each part's converter input. */
const renderParts = async (parts: readonly Part[], options: Partial<ResolveModelsOptions> = {}) => {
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
  const resolution = await resolveModels(circuitJson, { ...offline, ...options });
  const { input } = resolution;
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
    circuitJson,
    resolution,
    /** The `cad_component_id` of a part. */
    id: (name: string) => String(of(circuitJson, name)['cad_component_id']),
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

  // Audit Finding 2: footprinter's origin is not its pad centre for these, so only the pad pairs place them.
  it('places a fitted model by its pad pairs at every turn and on the bottom layer', async () => {
    const placements = [
      { pcbRotation: 0, layer: 'top' },
      { pcbRotation: 90, layer: 'top' },
      { pcbRotation: 180, layer: 'top' },
      { pcbRotation: 270, layer: 'top' },
      { pcbRotation: 0, layer: 'bottom' },
      { pcbRotation: 90, layer: 'bottom' },
    ];
    const footprints = ['to92', 'to92_inline', 'to220', 'sot89'];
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
    const pack = await loadKicadPack();
    const pcbOf = (name: string) =>
      board.circuitJson.find(
        (element) =>
          element.type === 'pcb_component' && element['pcb_component_id'] === board.resolved(name)['pcb_component_id'],
      )!;

    for (const footprint of footprints) {
      for (const index of placements.keys()) {
        const name = `${footprint}_${index}`;
        const cad = board.resolved(name);
        const entry = pack.entry(board.entry(name) ?? '');
        expect(entry, name).toBeDefined();
        const pcb = pcbOf(name);
        const rotation = Number(pcb['rotation'] ?? 0);
        const bottom = pcb['layer'] === 'bottom';
        const position = cad['position'] as { x: number; y: number };
        const origin = cad['model_origin_position'] as { x: number; z: number };
        // The model's frame onto the board as the converter places it: about its origin, turned by the fit, mirrored
        // for the bottom layer and turned by the part.
        const place = ({ x, y }: { x: number; y: number }) => {
          const turn = (board.turn(name) * Math.PI) / 180;
          const [fx, fy] = [
            (x - origin.x) * Math.cos(turn) - (y - origin.z) * Math.sin(turn),
            (x - origin.x) * Math.sin(turn) + (y - origin.z) * Math.cos(turn),
          ];
          const mx = bottom ? -fx : fx;
          const angle = (rotation * Math.PI) / 180;
          return {
            x: position.x + mx * Math.cos(angle) - fy * Math.sin(angle),
            y: position.y + mx * Math.sin(angle) + fy * Math.cos(angle),
          };
        };
        // oxlint-disable-next-line no-await-in-loop -- footprints are cached per entry.
        const modelPads = ((await loadPackFootprint(entry!, noFetch)) as Array<Record<string, unknown>>).flatMap(
          (element) => padOfElement(element) ?? [],
        );
        const partPads = board.circuitJson.filter(
          (element) =>
            (element.type === 'pcb_plated_hole' || element.type === 'pcb_smtpad') &&
            element['pcb_component_id'] === pcb['pcb_component_id'],
        );
        for (const element of partPads) {
          const pad = padOfElement(element)!;
          // SOT-89's tab is drawn differently by footprinter and KiCad; its pins 1 and 3 place it.
          if (footprint === 'sot89' && pad.pin === '2') {
            continue;
          }
          const nearest = Math.min(
            ...modelPads
              .filter((model) => model.pin === pad.pin)
              .map((model) => {
                const placed = place(model);
                return Math.hypot(placed.x - pad.x, placed.y - pad.y);
              }),
          );
          // TO-220's pitch is 2.6 mm in footprinter and 2.54 mm in KiCad.
          expect(nearest, `${name} pin ${pad.pin}`).toBeLessThan(0.07);
        }
      }
    }
  }, 60_000);

  it('checks fitted models after conversion and refuses one placed off its copper', async () => {
    const parts = [
      { element: 'chip', name: 'Q1', footprint: 'to92' },
      { element: 'chip', name: 'Q2', footprint: 'to92' },
    ];
    const first = await renderParts(parts);
    expect([...first.resolution.alignmentChecked].toSorted()).toEqual([first.id('Q1'), first.id('Q2')].toSorted());

    const refused = await renderParts(parts, { misaligned: new Map([['cad_component_0', 1.61]]) });
    const q1 = refused.id('Q1') === 'cad_component_0' ? 'Q1' : 'Q2';
    const other = q1 === 'Q1' ? 'Q2' : 'Q1';
    expect(String(refused.resolved(q1)['model_glb_url'])).toMatch(/^tau-models:generic\//u);
    expect(refused.entry(other)).toBe('Package_TO_SOT_THT/TO-92');
    expect(refused.resolution.issues).toHaveLength(1);
    expect(refused.resolution.issues[0]?.severity).toBe('warning');
    expect(refused.resolution.issues[0]?.details).toMatchObject({
      reason: 'model-misaligned',
      components: [q1],
      url: 'tau-models:kicad/Package_TO_SOT_THT/TO-92.glb',
      residual: 1.61,
    });
  }, 60_000);
});
