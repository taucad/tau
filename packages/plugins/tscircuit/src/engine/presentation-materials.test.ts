import { Document, NodeIO } from '@gltf-transform/core';
import type { Primitive } from '@gltf-transform/core';
import type { Transmission } from '@gltf-transform/extensions';
import { transformMesh } from '@gltf-transform/functions';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import { loadKicadPack } from '#kicad-pack.js';
import {
  applyPartAppearances,
  authoredFinish,
  kicadPalette,
  ledTint,
  matchKicadPalette,
  metalReflectance,
  resolveFinish,
} from '#engine/presentation-materials.js';
import type { KicadColorName, PartAppearance, Rgb } from '#engine/presentation-materials.js';

const srgbToLinear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
/** A KiCad colour as the converter hands it over: linear, quantised to 8 bits. */
const asConverted = (color: Rgb): number[] => [...color.map((value) => Math.round(srgbToLinear(value) * 255) / 255), 1];

const metalNames = new Set<string>([
  'metal grey pins',
  'gold pins',
  'metal grey',
  'metal aluminum',
  'metal bronze',
  'metal silver',
  'metal copper',
]);

describe('KiCad palette lookup', () => {
  it.each(Object.entries(kicadPalette) as Array<[KicadColorName, Rgb]>)('matches %s to itself', (name, color) => {
    expect(matchKicadPalette(color)).toBe(name);
  });

  it('decodes a KiCad colour once and finds its palette entry', () => {
    expect(resolveFinish(asConverted(kicadPalette['gold pins']), { source: 'kicad' })).toMatchObject({
      rule: 'gold pins',
      finish: { metallic: 1 },
    });
    // The light-brown axial resistor lacquer is plastic, not gold.
    expect(resolveFinish(asConverted(kicadPalette['light brown body']), { source: 'kicad' })).toMatchObject({
      rule: 'light brown body',
      finish: { metallic: 0 },
    });
  });

  it('never turns KiCad red into ceramic tan', () => {
    expect(resolveFinish(asConverted(kicadPalette['red body']), { source: 'kicad' }).rule).toBe('red body');
  });

  it('makes an LED body its lens, tinted by the LED colour', () => {
    const appearance: PartAppearance = {
      source: 'kicad',
      lens: { color: kicadPalette['red body'], form: 'body' },
      ledColor: [0.2, 0.82, 0.2],
    };
    const { rule, finish } = resolveFinish(asConverted(kicadPalette['red body']), appearance);
    expect(rule).toBe('lens');
    expect(finish.color).toEqual([0.2, 0.82, 0.2]);
    expect(finish.translucent).toBeDefined();
    expect(resolveFinish(asConverted(kicadPalette['metal grey pins']), appearance).rule).toBe('metal grey pins');
  });

  it('classifies authored sRGB colours by family', () => {
    expect(authoredFinish([1, 0.84, 0]).metallic).toBe(1);
    expect(authoredFinish([0.8, 0.8, 0.8]).metallic).toBe(1);
    expect(authoredFinish([0.52, 0.42, 0.3])).toMatchObject({ metallic: 0, color: [0.52, 0.42, 0.3] });
  });

  it('reads a user glTF exported from KiCad by its palette, and nothing near it', () => {
    // A KiCad pin header exported to GLB: its gold is too pale for the authored gold family.
    expect(resolveFinish(asConverted(kicadPalette['gold pins']), { source: 'linear' })).toMatchObject({
      rule: 'gold pins',
      finish: { metallic: 1 },
    });
    expect(resolveFinish(asConverted(kicadPalette['metal silver']), { source: 'linear' }).finish.metallic).toBe(1);
    // An authored tan 0.03 from KiCad's gold is the user's own colour, not KiCad's.
    const [r, g, b] = kicadPalette['gold pins'];
    expect(resolveFinish(asConverted([r, g - 0.03, b]), { source: 'linear' }).rule).toBe('authored');
  });

  it('gives metals their measured reflectance in linear light', () => {
    for (const [name, measured] of [
      ['gold pins', metalReflectance.gold],
      ['metal copper', metalReflectance.copper],
      ['metal aluminum', metalReflectance.aluminium],
    ] as const) {
      const { finish } = resolveFinish(asConverted(kicadPalette[name]), { source: 'kicad' });
      expect(finish.metallic).toBe(1);
      for (const [channel, value] of finish.color.entries()) {
        expect(srgbToLinear(value)).toBeCloseTo(measured[channel]!, 3);
      }
    }
  });

  it('reads an authored package body as moulded epoxy and its uncoloured terminals as tin (W4)', () => {
    const moulded: PartAppearance = { source: 'srgb', moulded: true };
    const body = resolveFinish([0.5, 0.5, 0.5, 1], moulded, { top: true });
    expect(body.rule).toBe('moulded');
    expect(Math.max(...body.finish.color)).toBeLessThan(0.15);
    expect(resolveFinish([1, 1, 1, 1], moulded)).toMatchObject({ rule: 'tin', finish: { metallic: 1 } });
    // Only a neutral mid grey at the top: a light grey top stays tin, a coloured one stays its colour.
    expect(resolveFinish([0.8, 0.8, 0.8, 1], moulded, { top: true }).finish.metallic).toBe(1);
    expect(resolveFinish([0.2, 0.5, 0.3, 1], moulded, { top: true }).rule).toBe('authored');
    // Not a package: the same grey is grey plastic.
    expect(resolveFinish([0.5, 0.5, 0.5, 1], { source: 'srgb' }, { top: true }).finish.color).toEqual([0.5, 0.5, 0.5]);
  });
});

describe('LED colour', () => {
  it.each([
    ['red', undefined, 'red'],
    ['GREEN', undefined, 'green'],
    ['warm_white', undefined, 'warm'],
    [undefined, '470nm', 'blue'],
    [undefined, '590nm', 'yellow'],
    [undefined, 630, 'red'],
  ] as const)('reads color %s, wavelength %s', (color, wavelength, expected) => {
    const tint = ledTint(color, wavelength);
    const reference = {
      red: ledTint('red', undefined),
      green: ledTint('green', undefined),
      blue: ledTint('blue', undefined),
      yellow: ledTint('yellow', undefined),
      warm: ledTint('warm white', undefined),
    }[expected];
    expect(tint).toEqual(reference);
  });

  it('reads CSS hex colours and returns undefined without information', () => {
    expect(ledTint('#ff8000', undefined)).toEqual([1, 128 / 255, 0]);
    expect(ledTint(undefined, undefined)).toBeUndefined();
  });
});

describe('KiCad pack materials (gallery audit)', async () => {
  const pack = await loadKicadPack();
  const io = new NodeIO();
  const rows = await Promise.all(
    pack.entries.map(async (entry) => {
      const document = await io.readBinary(new Uint8Array(await readFile(entry.model)));
      // The colour code needs a resistance; the audit reads the pack's own materials.
      const { materials, lens } = entry.appearance ?? {};
      const appearance: PartAppearance = {
        source: 'kicad',
        ...(materials ? { materials } : {}),
        ...(lens ? { lens } : {}),
      };
      return document
        .getRoot()
        .listMaterials()
        .map((material) => ({
          entry,
          // The converter rounds each factor to 8 bits before writing it back.
          resolved: resolveFinish(
            material.getBaseColorFactor().map((value) => Math.round(value * 255) / 255),
            appearance,
          ),
        }));
    }),
  );
  const materials = rows.flat();

  it('resolves every pack material to a palette entry, an override or a lens', () => {
    const unmatched = materials.filter(({ resolved }) => resolved.rule === 'unmatched');
    expect(unmatched.map(({ entry }) => entry.name)).toEqual([]);
    expect(materials.length).toBe(302);
  });

  it('keeps metals metal and dielectrics dielectric', () => {
    for (const { entry, resolved } of materials) {
      const name = resolved.rule.replace(/^override:/u, '');
      // A PLCC LED's window floor is its lead frame.
      const isMetal = metalNames.has(name) || name === 'leadframe' || name === 'window';
      expect(resolved.finish.metallic, `${entry.name}: ${resolved.rule}`).toBe(isMetal ? 1 : 0);
    }
  });

  it('uses every override and gives every LED model a lens', () => {
    for (const entry of pack.entries) {
      for (const override of entry.appearance?.materials ?? []) {
        expect(
          materials.some(
            ({ entry: owner, resolved }) => owner === entry && resolved.rule === `override:${override.finish}`,
          ),
          `${entry.name}: ${override.finish}`,
        ).toBe(true);
      }
      if (entry.name.startsWith('LED_THT/')) {
        expect(materials.some(({ entry: owner, resolved }) => owner === entry && resolved.rule === 'lens')).toBe(true);
      }
    }
    // The chip LEDs' moulded lens is its own part of Tau's body; only a generic LED body needs a cap cut from it.
    const lensed = pack.entries.filter(
      (entry) => entry.name.startsWith('LED_SMD/') && entry.appearance?.lens?.form === 'body',
    );
    expect(lensed.map((entry) => entry.name)).toEqual([
      'LED_SMD/LED_0402_1005Metric',
      'LED_SMD/LED_0603_1608Metric',
      'LED_SMD/LED_0805_2012Metric',
      'LED_SMD/LED_1206_3216Metric',
    ]);
    for (const entry of lensed) {
      expect(
        materials.filter(({ entry: owner, resolved }) => owner === entry && resolved.rule === 'lens'),
        entry.name,
      ).toHaveLength(1);
    }
    const windowed = pack.entries.filter((entry) => entry.appearance?.lens?.form === 'window');
    expect(windowed.map((entry) => entry.name)).toEqual([
      'LED_SMD/LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm',
      'LED_SMD/LED_RGB_5050-6',
    ]);
    for (const entry of windowed) {
      expect(
        materials.filter(({ entry: owner, resolved }) => owner === entry && resolved.rule === 'window'),
      ).toHaveLength(1);
    }
  });
});

describe('applyPartAppearances', () => {
  const box = (document: Document, color: Rgb, top: number) => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, top, 0, 0, top, 1, 1, top, 1, 0, 0, 1]);
    return document
      .createPrimitive()
      .setAttribute('POSITION', document.createAccessor().setType('VEC3').setArray(positions))
      .setMaterial(
        document.createMaterial().setBaseColorFactor(asConverted(color) as [number, number, number, number]),
      );
  };
  const transmissionOf = (material: ReturnType<Primitive['getMaterial']> | undefined) =>
    material?.getExtension<Transmission>('KHR_materials_transmission');

  it('gives LEDs that share a mesh their own lens colours', () => {
    const document = new Document();
    const mesh = document
      .createMesh()
      .addPrimitive(box(document, kicadPalette['red body'], 8))
      .addPrimitive(box(document, kicadPalette['metal grey pins'], 1));
    const scene = document.createScene();
    const red = document.createNode('LED1').setMesh(mesh);
    const green = document.createNode('LED2').setMesh(mesh);
    scene.addChild(red).addChild(green);
    const lens = { color: kicadPalette['red body'], form: 'body' } as const;
    const appearances = new Map<string, PartAppearance>([
      ['LED1', { source: 'kicad', lens, ledColor: [0.9, 0.08, 0.05] }],
      ['LED2', { source: 'kicad', lens, ledColor: [0.2, 0.82, 0.2] }],
    ]);
    applyPartAppearances(document, [red, green], (name) => appearances.get(name));

    expect(red.getMesh()).not.toBe(green.getMesh());
    const [redLens, redLeads] = red
      .getMesh()!
      .listPrimitives()
      .map((primitive) => primitive.getMaterial());
    const [greenLens, greenLeads] = green
      .getMesh()!
      .listPrimitives()
      .map((primitive) => primitive.getMaterial());
    expect(transmissionOf(redLens)?.getTransmissionFactor()).toBeGreaterThan(0.3);
    expect(redLens!.getBaseColorFactor()[0]).toBeGreaterThan(redLens!.getBaseColorFactor()[1]);
    expect(greenLens!.getBaseColorFactor()[1]).toBeGreaterThan(greenLens!.getBaseColorFactor()[0]);
    // Identical finishes share one material.
    expect(redLeads).toBe(greenLeads);
    expect(redLeads!.getMetallicFactor()).toBe(1);
    // The converter's own materials are gone.
    expect(document.getRoot().listMaterials()).toHaveLength(3);
  });

  it.each([
    ['top', 1],
    ['bottom', -1],
  ] as const)('rounds the lens cap of a generic LED on the %s layer', (_, up) => {
    const document = new Document();
    const node = document
      .createNode('LED1')
      .setMesh(document.createMesh().addPrimitive(box(document, kicadPalette['white body'], up)))
      .setTranslation([0, up, 0]);
    document.createScene().addChild(node);
    applyPartAppearances(document, [node], () => ({
      source: 'kicad',
      lens: { color: kicadPalette['white body'], form: 'cap' },
    }));
    const cap = node.getMesh()!.listPrimitives()[1]!;
    const [position, normal] = [cap.getAttribute('POSITION')!, cap.getAttribute('NORMAL')!];
    const [min, max] = [position.getMin([]), position.getMax([])];
    // The lens spans the package's upper half, on the side its layer faces.
    expect([min[1]! * up, max[1]! * up].toSorted((a, b) => a - b)).toEqual([
      expect.closeTo(0.501, 5),
      expect.closeTo(1, 5),
    ]);
    const indices = cap.getIndices()!.getArray()!;
    const at = (vertex: number) => position.getElement(vertex, []);
    const steps = new Set<number>();
    for (let start = 0; start < indices.length; start += 3) {
      const [a, b, c] = [at(indices[start]!), at(indices[start + 1]!), at(indices[start + 2]!)];
      const [u, v] = [b.map((value, axis) => value - a[axis]!), c.map((value, axis) => value - a[axis]!)];
      const face = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const own = normal.getElement(indices[start]!, []);
      // Each triangle winds the way its normals point, whichever layer the part is on.
      expect(face[0]! * own[0]! + face[1]! * own[1]! + face[2]! * own[2]!).toBeGreaterThan(0);
      steps.add(Math.round(own[1]! * up * 10));
    }
    // Its sides roll into the top through intermediate normals: no sharp upper edge.
    expect(steps.size).toBeGreaterThan(4);
  });

  it('caps an SMD LED package with a lens over its upper half', () => {
    const document = new Document();
    const node = document
      .createNode('LED1')
      .setMesh(document.createMesh().addPrimitive(box(document, kicadPalette['white body'], 1)));
    document.createScene().addChild(node);
    applyPartAppearances(document, [node], () => ({
      source: 'kicad',
      lens: { color: kicadPalette['white body'], form: 'cap' },
      ledColor: [0.1, 0.3, 0.95],
    }));
    const [body, cap] = node.getMesh()!.listPrimitives();
    expect(body!.getAttribute('POSITION')!.getMax([])[1]).toBeCloseTo(0.5, 5);
    expect(cap!.getAttribute('POSITION')!.getMax([])[1]).toBeCloseTo(1, 5);
    expect(transmissionOf(cap!.getMaterial())).toBeTruthy();
    expect(transmissionOf(body!.getMaterial())).toBeFalsy();
  });

  it.each(['LED_SMD/LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm', 'LED_SMD/LED_RGB_5050-6'])(
    'fills the window of %s with clear epoxy and leaves its body opaque',
    async (name) => {
      const pack = await loadKicadPack();
      const entry = pack.entries.find((candidate) => candidate.name === name)!;
      const document = await new NodeIO().readBinary(new Uint8Array(await readFile(entry.model)));
      const nodes = document
        .getRoot()
        .listNodes()
        .filter((node) => node.getMesh());
      const [mesh] = nodes.map((node) => node.getMesh()!);
      // The pack's models are Z-up; the converter hands them over Y-up.
      transformMesh(mesh!, [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
      const top = Math.max(
        ...mesh!.listPrimitives().map((primitive) => primitive.getAttribute('POSITION')!.getMax([])[1]!),
      );
      applyPartAppearances(document, nodes, () => ({ source: 'kicad', lens: entry.appearance!.lens! }));

      const primitives = nodes.flatMap((node) => node.getMesh()!.listPrimitives());
      const clear = primitives.filter((primitive) => transmissionOf(primitive.getMaterial()));
      // Only the epoxy over the die is clear: the white package, the leads and the cup floor stay opaque.
      expect(clear).toHaveLength(1);
      expect(transmissionOf(clear[0]!.getMaterial())!.getTransmissionFactor()).toBe(1);
      const epoxy = clear[0]!.getAttribute('POSITION')!;
      expect(epoxy.getMin([])[1]).toBeCloseTo(epoxy.getMax([])[1]!, 5);
      expect(epoxy.getMax([])[1]).toBeGreaterThan(top - 0.02);
      expect(epoxy.getMax([])[1]).toBeLessThan(top);
      // The white package stays an opaque dielectric; the cup floor and the leads are metal.
      const opaque = primitives.filter((primitive) => !clear.includes(primitive));
      const [body, ...metals] = opaque.toSorted(
        (a, b) => a.getMaterial()!.getMetallicFactor() - b.getMaterial()!.getMetallicFactor(),
      );
      expect(body!.getMaterial()!.getMetallicFactor()).toBe(0);
      expect(Math.min(...body!.getMaterial()!.getBaseColorFactor().slice(0, 3))).toBeGreaterThan(0.6);
      expect(metals.map((primitive) => primitive.getMaterial()!.getMetallicFactor())).toEqual([1, 1]);
    },
  );
});
