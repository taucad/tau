/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFile } from 'node:fs/promises';
import { fp } from '@tscircuit/footprinter';
import { describe, expect, it } from 'vitest';

import {
  centredPads,
  entryKind,
  entryNameKey,
  familyLinks,
  kicadCathodePin,
  padFit,
  padOfElement,
  padsByRole,
} from '#engine/pack-resolver.js';
import type { PackPad } from '#engine/pack-resolver.js';
import {
  kicadFootprintCacheUrl,
  kicadNameOfModelUrl,
  loadKicadPack,
  loadPackFootprint,
  loadPackModel,
  loadPackPadCentre,
  packFootprintElements,
  packModelUrl,
  resolvePackModel,
} from '#kicad-pack.js';

const pack = await loadKicadPack();
const kicadPack = pack.entries;

/** A footprinter row of the catalogue as it was before the resolver (`fixtures/kicad-pack/`). */
type LegacyRow = { string: string; ftype?: string; entry: string; rotation: number };
const legacyRows = JSON.parse(
  await readFile(new URL('fixtures/kicad-pack/legacy-footprinter-rows.json', import.meta.url), 'utf8'),
) as LegacyRow[];

const noFetch: typeof globalThis.fetch = async () => {
  throw new Error('pack assets load from disk in Node');
};

describe('KiCad pack', () => {
  it('names every asset so a bundler can emit it under a tar header name', () => {
    // Vite emits an asset as `<name>-<8-character hash>.<ext>` once it outgrows the inline limit, and the UI's
    // serve layer packs those files into a ustar archive, whose names hold at most 100 bytes.
    const tooLong = kicadPack
      .flatMap((entry) => [entry.footprint, entry.model])
      .map((url) => url.pathname.split('/').at(-1) ?? '')
      .filter((name) => Buffer.byteLength(name) + '-12345678'.length > 100);
    expect(tooLong).toEqual([]);
  });

  it('names each footprint once and lists no footprinter strings or turns', () => {
    const names = kicadPack.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of kicadPack) {
      expect(Object.keys(entry).sort(), entry.name).toEqual(
        ['appearance', 'footprint', 'model', 'name'].filter((key) => key in entry),
      );
    }
  });

  it.each(kicadPack.map((entry) => [entry.name, entry] as const))(
    'ships %s as a footprint and a GLB',
    async (_, entry) => {
      const footprint = await loadPackFootprint(entry, noFetch);
      expect(Array.isArray(footprint)).toBe(true);
      const elements = footprint as Array<{ type: string; text?: string }>;
      expect(elements.some((element) => element.type === 'pcb_smtpad' || element.type === 'pcb_plated_hole')).toBe(
        true,
      );
      // Fabrication notes are stripped and only the reference designator text is kept.
      expect(elements.some((element) => element.type.startsWith('pcb_fabrication_note'))).toBe(false);
      expect(
        elements
          .filter((element) => element.type === 'pcb_silkscreen_text')
          .every((element) => element.text === 'REF**'),
      ).toBe(true);
      const glb = await loadPackModel(entry, noFetch);
      expect(new TextDecoder().decode(glb.subarray(0, 4))).toBe('glTF');
      expect(glb).toEqual(new Uint8Array(await readFile(entry.model)));
    },
  );

  it('maps KiCad names and model URLs to entries', () => {
    const name = 'Package_SO/SOIC-8_3.9x4.9mm_P1.27mm';
    const entry = pack.entry(name);
    expect(entry?.name).toBe(name);
    expect(kicadNameOfModelUrl(`${kicadFootprintCacheUrl}/${name}.step`)).toBe(name);
    expect(kicadNameOfModelUrl(`${kicadFootprintCacheUrl}/${encodeURIComponent('Lib/A,B')}.wrl?x=1`)).toBe('Lib/A,B');
    expect(kicadNameOfModelUrl('https://example.com/Package_SO/x.step')).toBeUndefined();
    expect(pack.ofModelUrl(packModelUrl(entry!))).toBe(entry);
    expect(pack.ofModelUrl('tau-models:kicad/Unknown/Part.glb')).toBeUndefined();
  });

  it('finds the pad centre of a KiCad footprint whose origin is pin 1', async () => {
    const header = pack.entry('Connector_PinHeader_2.54mm/PinHeader_1x02_P2.54mm_Vertical')!;
    expect(await loadPackPadCentre(header, noFetch)).toEqual({ x: 0, y: -1.27 });
    const terminal = pack.entry('TerminalBlock_Phoenix/TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal')!;
    expect(await loadPackPadCentre(terminal, noFetch)).toEqual({ x: 2.54, y: 0 });
    // A centred SMD footprint keeps its origin.
    const soic = await loadPackPadCentre(pack.entry('Package_SO/SOIC-8_3.9x4.9mm_P1.27mm')!, noFetch);
    expect(soic.x).toBeCloseTo(0, 6);
    expect(soic.y).toBeCloseTo(0, 6);
  });
});

/** A footprinter string's own pads, centred, as footprinter draws them. */
const padsOfString = (value: string): PackPad[] =>
  centredPads(
    (fp.string(value).circuitJson() as Array<Record<string, unknown>>).flatMap(
      (element) => padOfElement(element) ?? [],
    ),
  );

const resolveString = async (footprinterString: string, ftype?: string, cathodePin?: string) =>
  resolvePackModel(
    pack,
    {
      footprinterString,
      pads: padsOfString(footprinterString),
      ...(ftype === undefined ? {} : { ftype }),
      ...(cathodePin === undefined ? {} : { cathodePin }),
    },
    noFetch,
  );

/** Core hints an `<led>`'s and a `<diode>`'s pin 2 `cathode` (`diode-orientation.test.ts` renders them through core). */
const coreCathodePin = '2';

describe('pack resolution by kind, name and pad fit', () => {
  // Acceptance 1. The 73 footprinter rows the catalogue listed by hand before the resolver (string, ftype, entry and
  // `footprinterRotation`), frozen from it. A row without an ftype applied to any part, so it resolves as a <chip>.
  // The eight LED rows turn by role: with core's cathode on pin 2, the model's pad 1 (KiCad's cathode) turns onto it.
  it.each(legacyRows.map((row) => [row.string, row.ftype ?? 'simple_chip', row] as const))(
    'keeps the legacy mapping of %s as %s',
    async (value, ftype, row) => {
      const led = ftype === 'simple_led';
      const resolved = await resolveString(value, ftype, led ? coreCathodePin : undefined);
      expect(resolved?.entry.name).toBe(row.entry);
      expect(resolved?.turn).toBe(led ? (row.rotation + 180) % 360 : row.rotation);
    },
  );

  it('pairs a two-pad diode or LED model by the cathode and every other model by pin number', () => {
    const pads: PackPad[] = [
      { tht: false, pin: '1', x: -1, y: 0, width: 1, height: 1 },
      { tht: false, pin: '2', x: 1, y: 0, width: 1, height: 1 },
    ];
    const pins = (entry: string, cathode?: string) => padsByRole(pads, entry, cathode).map((pad) => pad.pin);
    expect(kicadCathodePin).toBe('1');
    expect(pins('Diode_SMD/D_SOD-123', '2')).toEqual(['2', '1']);
    expect(pins('LED_SMD/LED_0603_1608Metric', '2')).toEqual(['2', '1']);
    expect(pins('Diode_SMD/D_SOD-123', '1')).toEqual(['1', '2']);
    expect(pins('Diode_SMD/D_SOD-123')).toEqual(['1', '2']);
    expect(pins('Capacitor_SMD/CP_Elec_6.3x5.4', '2')).toEqual(['1', '2']);
    expect(pins('Package_TO_SOT_SMD/SOT-23', '2')).toEqual(['1', '2']);
    // The cathode-at-pad-1 rule is a two-terminal one: a six-pad RGB LED pairs by number.
    const six = [1, 2, 3, 4, 5, 6].map(
      (pin): PackPad => ({ tht: false, pin: String(pin), x: pin, y: 0, width: 1, height: 1 }),
    );
    expect(padsByRole(six, 'LED_SMD/LED_RGB_5050-6', '2').map((pad) => pad.pin)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
  });

  it('froze all 73 legacy rows', () => {
    expect(legacyRows).toHaveLength(73);
  });

  // Acceptance 5. Parameters footprinter accepts that move no pad leave the result as it was, and Tau keeps no list
  // of footprinter tokens: the parser reads the string.
  it.each([
    ['res0603', 'simple_resistor'],
    ['0603', 'simple_led'],
    ['soic8', 'simple_chip'],
    ['pinrow4', 'simple_pin_header'],
  ])('resolves %s the same whatever pad-neutral parameters follow it', async (value, ftype) => {
    const base = await resolveString(value, ftype);
    expect(base).toBeDefined();
    for (const suffix of ['_nopinlabels', '_color(red)', '_pinlabeltextalignleft']) {
      // oxlint-disable-next-line no-await-in-loop -- one comparison per suffix.
      const resolved = await resolveString(`${value}${suffix}`, ftype);
      expect({ entry: resolved?.entry.name, turn: resolved?.turn }, suffix).toEqual({
        entry: base?.entry.name,
        turn: base?.turn,
      });
    }
  });

  it('holds no footprinter token list, per-string rows or hand-set turns', async () => {
    const sources = await Promise.all(
      ['kicad-pack.ts', 'model-resolver.ts', 'engine/kicad-catalog.ts', 'engine/pack-resolver.ts'].map(async (path) =>
        readFile(new URL(path, import.meta.url), 'utf8'),
      ),
    );
    for (const source of sources) {
      // Reading the parser's own `nonpolarized` boolean is how polarity is known, not a token list; every other mention
      // of the token (a list, an alias, a suffix test) is still refused.
      const checked = source.replaceAll("json['nonpolarized'] === true", '');
      for (const token of ['nopinlabels', 'pinlabel', 'nonpolarized', 'anodepin', 'cathodepin', 'color(', 'od[']) {
        expect(checked).not.toContain(token);
      }
      expect(source).not.toMatch(/footprinters\s*:|footprinterRotation|forFootprinter|cosmeticToken/u);
    }
  });

  // Acceptance 7.
  it('gives a string footprinter cannot parse no pack model, without throwing', async () => {
    const pads = padsOfString('res0603');
    await expect(
      resolvePackModel(pack, { footprinterString: 'notafootprint_x', ftype: 'simple_chip', pads }, noFetch),
    ).resolves.toBeUndefined();
    expect(pack.nominate('', 'simple_chip')).toEqual([]);
  });

  it('refuses body-only options no family link declares', async () => {
    expect(await resolveString('pinrow4', 'simple_pin_header')).toBeDefined();
    expect(await resolveString('pinrow4_female', 'simple_pin_header')).toBeUndefined();
    expect(await resolveString('pinrow4_rightangle', 'simple_pin_header')).toBeUndefined();
    expect(familyLinks.flatMap((link) => link.options ?? [])).toEqual([]);
  });

  it('reads an entry kind from its library and its name from the KiCad name', () => {
    expect(entryKind('Capacitor_SMD/CP_Elec_6.3x5.4')).toBe('polarized-capacitor');
    expect(entryKind('Capacitor_SMD/C_0603_1608Metric')).toBe('capacitor');
    expect(entryKind('Crystal/Crystal_HC49-U_Vertical')).toBe('package');
    expect(entryNameKey('Capacitor_SMD/C_1812_4532Metric')).toMatchObject({ size: '1812' });
    expect(entryNameKey('Package_DFN_QFN/QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm').functions).toContain('qfn');
    expect(entryNameKey('Diode_SMD/D_SOD-123').functions).toEqual(['sod123']);
    expect(entryNameKey('Package_TO_SOT_SMD/TO-252-2').functions).toContain('dpak');
  });

  it('fits SMD pads by mutual centre-within-copper and through-hole pads by a quarter of the hole', () => {
    const smd = (x: number, pin: string, width = 1): PackPad => ({ tht: false, pin, x, y: 0, width, height: 1 });
    const tht = (x: number, pin: string): PackPad => ({ tht: true, pin, x, y: 0, width: 1.7, height: 1.7, hole: 1 });
    expect(padFit([smd(-1, '1'), smd(1, '2')], [smd(-1.4, '1'), smd(1.4, '2')])).toMatchObject({ turn: 0 });
    expect(padFit([smd(-1, '1'), smd(1, '2')], [smd(-1.6, '1'), smd(1.6, '2')])).toBeUndefined();
    // Numbers must agree: reversed pads fit only half a turn round.
    expect(padFit([smd(-1, '1'), smd(1, '2')], [smd(1, '1'), smd(-1, '2')])).toMatchObject({ turn: 180 });
    expect(padFit([tht(-1.27, '1'), tht(1.27, '2')], [tht(-1.5, '1'), tht(1.5, '2')])).toBeDefined();
    expect(padFit([tht(-1, '1'), tht(1, '2')], [tht(-1.27, '1'), tht(1.27, '2')])).toBeUndefined();
    // A model pad with no partner is allowed; a part pad with none is not.
    expect(padFit([smd(-1, '1'), smd(1, '2')], [smd(-1, '1'), smd(1, '2'), smd(0, '3')])).toBeDefined();
    expect(padFit([smd(-1, '1'), smd(1, '2'), smd(0, '3')], [smd(-1, '1'), smd(1, '2')])).toBeUndefined();
    // A part pad with no pin number takes the nearest model pad left over.
    expect(
      padFit([smd(-1, '1'), smd(1, '2'), { ...smd(0, '0'), pin: undefined }], [smd(-1, '1'), smd(1, '2'), smd(0, '9')]),
    ).toBeDefined();
  });
});

describe('packFootprintElements', () => {
  it('draws an outlined silkscreen circle as a closed path on its circle and drops fabrication notes and value text', () => {
    const circle = {
      type: 'pcb_silkscreen_circle',
      pcb_silkscreen_circle_id: 'pcb_silkscreen_circle_0',
      pcb_component_id: 'pcb_component_0',
      center: { x: 1.27, y: 0 },
      radius: 2.5,
      layer: 'top',
      stroke_width: 0.12,
      is_filled: false,
    };
    const [path, ...rest] = packFootprintElements([
      circle,
      { type: 'pcb_fabrication_note_text', text: 'R1' },
      { type: 'pcb_silkscreen_text', text: 'R_0603' },
      { type: 'pcb_silkscreen_text', text: 'REF**' },
    ]) as Array<Record<string, unknown>>;
    expect(path).toMatchObject({
      type: 'pcb_silkscreen_path',
      pcb_silkscreen_path_id: 'pcb_silkscreen_path_0',
      pcb_component_id: 'pcb_component_0',
      layer: 'top',
      stroke_width: 0.12,
    });
    const route = path?.['route'] as Array<{ x: number; y: number }>;
    expect(route.at(0)?.x).toBeCloseTo(route.at(-1)?.x ?? Number.NaN);
    expect(route.at(0)?.y).toBeCloseTo(route.at(-1)?.y ?? Number.NaN);
    for (const point of route) {
      expect(Math.hypot(point.x - 1.27, point.y)).toBeCloseTo(2.5);
    }
    expect(rest).toEqual([{ type: 'pcb_silkscreen_text', text: 'REF**' }]);
  });

  it('leaves no silkscreen circle in the pack, which core would drop', async () => {
    const footprints = await Promise.all(kicadPack.map(async (entry) => loadPackFootprint(entry, noFetch)));
    expect(
      footprints.flat().filter((element) => (element as { type?: string }).type === 'pcb_silkscreen_circle'),
    ).toEqual([]);
  });
});
