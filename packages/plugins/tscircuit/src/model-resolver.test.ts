/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { isRecordObject } from '@taucad/runtime/kernel';
import type { KernelIssue } from '@taucad/runtime/types';
import { describe, expect, it, vi } from 'vitest';

import { padSurfaceHeight } from '#engine/board-geometry.js';
import { parseGenericBodyUrl } from '#engine/generic-body.js';
import { kicadFootprintCacheUrl } from '#kicad-pack.js';
import {
  canonicalModelReferences,
  decodeDataUrl,
  modelReferenceOf,
  normalizeModelUrl,
  resolveModels,
  withoutCachebust,
} from '#model-resolver.js';
import type { ResolveModelsOptions, ResolverElement, StoredModel } from '#model-resolver.js';

// Synthetic references only: no URL here names a real asset.
const cdn = 'https://modelcdn.tscircuit.com/synthetic';
const admittedOf =
  (...hosts: string[]) =>
  (url: string): boolean => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && hosts.includes(parsed.hostname);
    } catch {
      return false;
    }
  };
const fetchAsset = vi.fn(async (): Promise<Response> => {
  throw new Error('no bundled asset is read by these fixtures');
});
/** An empty asset store and the hosts the kernel admits. */
const offline: ResolveModelsOptions = { isAdmittedUrl: admittedOf('modelcdn.tscircuit.com'), fetchAsset };
const triangleBytes = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');

/** One part: a 4 x 3 mm courtyard at (5, 2) and a cad_component carrying `model`. */
const partOf = (name: string, model: Record<string, unknown>, ftype = 'simple_chip'): ResolverElement[] => [
  { type: 'source_component', source_component_id: `source_${name}`, name, ftype },
  { type: 'pcb_component', pcb_component_id: `pcb_${name}`, center: { x: 5, y: 2 }, rotation: 0, width: 3, height: 1 },
  { type: 'pcb_courtyard_rect', pcb_component_id: `pcb_${name}`, center: { x: 5, y: 2 }, width: 4, height: 3 },
  {
    type: 'cad_component',
    cad_component_id: `cad_${name}`,
    pcb_component_id: `pcb_${name}`,
    source_component_id: `source_${name}`,
    position: { x: 5, y: 2, z: 0.8 },
    rotation: { x: 0, y: 0, z: 0 },
    ...model,
  },
];

/** The height of a top-side part seated on its pads, from core's placement on the 1.6 mm board's laminate face. */
const seatedTop = 0.8 + padSurfaceHeight;

/**
 * A top-side part as the resolver's post-condition hands it on: with its model origin named, the authored one by
 * default, and seated on its pads.
 */
const withOrigin = (element: ResolverElement | undefined): ResolverElement => {
  const position = element!['position'] as { x: number; y: number; z: number };
  return {
    ...element!,
    position: { ...position, z: position.z + padSurfaceHeight },
    model_origin_position: { x: 0, y: 0, z: 0 },
  };
};

const reasonOf = (issue: KernelIssue): unknown => (isRecordObject(issue.details) ? issue.details['reason'] : undefined);

const cadOf = (input: readonly ResolverElement[], name: string): ResolverElement => {
  const cad = input.find(
    (element) => element.type === 'cad_component' && element['cad_component_id'] === `cad_${name}`,
  );
  if (!cad) {
    throw new Error(`No cad_component for ${name}`);
  }
  return cad;
};

describe('model references', () => {
  it('should strip only the cachebust_origin parameter and keep every other byte', () => {
    expect(withoutCachebust(`${cdn}/a.obj?uuid=1&cachebust_origin=https%3A%2F%2Ftau.example`)).toBe(
      `${cdn}/a.obj?uuid=1`,
    );
    expect(withoutCachebust(`${cdn}/a.obj?cachebust_origin=`)).toBe(`${cdn}/a.obj`);
    expect(withoutCachebust(`${cdn}/a.obj?cachebust_origin=&uuid=1#frag`)).toBe(`${cdn}/a.obj?uuid=1#frag`);
    expect(withoutCachebust(`${cdn}/a.obj?x_cachebust_origin=1`)).toBe(`${cdn}/a.obj?x_cachebust_origin=1`);
    expect(withoutCachebust('./part.obj')).toBe('./part.obj');
  });

  it('should canonicalize cad_component URLs and leave every other element as it is', () => {
    const source = { type: 'source_component', name: 'U1', url: `${cdn}/x?cachebust_origin=` };
    const cad = {
      type: 'cad_component',
      model_obj_url: `${cdn}/a.obj?uuid=1&cachebust_origin=`,
      model_mtl_url: `${cdn}/a.mtl?cachebust_origin=`,
      model_step_url: `${cdn}/a.step`,
    };
    const [sourceOut, cadOut] = canonicalModelReferences([source, cad]);
    expect(sourceOut).toBe(source);
    expect(cadOut).toEqual({
      type: 'cad_component',
      model_obj_url: `${cdn}/a.obj?uuid=1`,
      model_mtl_url: `${cdn}/a.mtl`,
      model_step_url: `${cdn}/a.step`,
    });
    const clean = { type: 'cad_component', model_glb_url: `${cdn}/a.glb` };
    expect(canonicalModelReferences([clean])[0]).toBe(clean);
  });

  it('should pick the reference the converter loads: STL, OBJ, GLB, glTF, then STEP, else VRML', () => {
    const all = {
      type: 'cad_component',
      model_stl_url: 's',
      model_obj_url: 'o',
      model_glb_url: 'b',
      model_gltf_url: 'g',
      model_step_url: 'p',
      model_wrl_url: 'w',
    };
    expect(modelReferenceOf(all)).toEqual({ format: 'stl', url: 's' });
    expect(modelReferenceOf({ ...all, model_stl_url: undefined })).toEqual({ format: 'obj', url: 'o' });
    expect(modelReferenceOf({ ...all, model_stl_url: undefined, model_obj_url: '' })).toEqual({
      format: 'glb',
      url: 'b',
    });
    expect(modelReferenceOf({ type: 'cad_component', model_gltf_url: 'g', model_step_url: 'p' })).toEqual({
      format: 'gltf',
      url: 'g',
    });
    expect(modelReferenceOf({ type: 'cad_component', model_step_url: 'p', model_wrl_url: 'w' })).toEqual({
      format: 'step',
      url: 'p',
    });
    expect(modelReferenceOf({ type: 'cad_component', model_wrl_url: 'w' })).toEqual({ format: 'wrl', url: 'w' });
    expect(modelReferenceOf({ type: 'cad_component', model_jscad: {} })).toBeUndefined();
  });

  it('should decode base64 and percent-encoded data: URLs and refuse malformed ones', () => {
    const text = decodeDataUrl('data:model/obj,v%200%200%200');
    expect(text?.mediaType).toBe('model/obj');
    expect(new TextDecoder().decode(text?.bytes)).toBe('v 0 0 0');
    const binary = decodeDataUrl('data:model/gltf-binary;base64,Z2xURg==');
    expect(binary?.mediaType).toBe('model/gltf-binary');
    expect([...(binary?.bytes ?? [])]).toEqual([0x67, 0x6c, 0x54, 0x46]);
    // Percent escapes are bytes, not UTF-8: %80 is byte 128 as in its base64 form, and a stray % stays as it is.
    expect([...(decodeDataUrl('data:application/octet-stream,%80%ff%')?.bytes ?? [])]).toEqual([0x80, 0xff, 0x25]);
    expect([...(decodeDataUrl('data:application/octet-stream;base64,gA==')?.bytes ?? [])]).toEqual([0x80]);
    expect(new TextDecoder().decode(decodeDataUrl('data:text/plain,caf%C3%A9 é')?.bytes)).toBe('café é');
    expect(decodeDataUrl('data:;base64,@@')).toBeUndefined();
    expect(decodeDataUrl('data:no-comma')).toBeUndefined();
  });
});

describe('resolveModels', () => {
  it('should replace an offline part-host model with a placeholder body inside the courtyard and one warning', async () => {
    const circuit = partOf('D_VBUS', {
      model_obj_url: `${cdn}/part.obj?uuid=1`,
      model_step_url: `${cdn}/part.step`,
      model_mtl_url: `${cdn}/part.mtl`,
      size: { x: 9, y: 9, z: 9 },
      model_unit_to_mm_scale_factor: 2.54,
      model_origin_position: { x: 1, y: 2, z: 3 },
    });

    const { input, issues, passThrough, reported } = await resolveModels(circuit, offline);

    const cad = cadOf(input, 'D_VBUS');
    const url = String(cad['model_glb_url']);
    // The courtyard less its 0.25 mm excess on each side, about the model's own position.
    expect(parseGenericBodyUrl(url)).toMatchObject({ width: 3.5, depth: 2.5, x: 0, y: 0 });
    expect(cad).toMatchObject({ model_origin_position: { x: 0, y: 0, z: 0 }, position: { x: 5, y: 2, z: seatedTop } });
    for (const field of ['model_obj_url', 'model_step_url', 'model_mtl_url', 'size', 'model_unit_to_mm_scale_factor']) {
      expect(cad, field).not.toHaveProperty(field);
    }
    expect(issues).toEqual([
      {
        message:
          "D_VBUS shows a placeholder body: its 3D model on modelcdn.tscircuit.com is not in the project's asset store, and this host does not download parts.",
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
        details: {
          producer: 'tscircuit',
          kind: 'model-placeholder',
          reason: 'offline',
          components: ['D_VBUS'],
          host: 'modelcdn.tscircuit.com',
          format: 'obj',
          url: `${cdn}/part.obj?uuid=1`,
        },
      },
    ]);
    expect(passThrough.size).toBe(0);
    expect([...reported]).toEqual([normalizeModelUrl(`${cdn}/part.obj?uuid=1`)]);
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it('should give a placeholder the footprint frame, whatever the authored model offset and turn', async () => {
    const circuit = [
      ...partOf('U1', {
        model_glb_url: 'https://parts.example.com/u1.glb',
        position: { x: 6, y: 2, z: 0.8 },
        rotation: { x: 90, y: 0, z: 45 },
      }),
    ];

    const { input, issues } = await resolveModels(circuit, offline);

    // The 4 x 3 courtyard less its excess, square to the footprint and centred on it: no 6.29 mm envelope.
    const cad = cadOf(input, 'U1');
    expect(parseGenericBodyUrl(String(cad['model_glb_url']))).toMatchObject({ width: 3.5, depth: 2.5, x: 0, y: 0 });
    expect(cad).toMatchObject({ position: { x: 5, y: 2, z: seatedTop }, rotation: { x: 0, y: 0, z: 0 } });
    expect(issues.map((issue) => issue.message)).toEqual([
      'U1 shows a placeholder body: its 3D model is on parts.example.com, which Tau does not download 3D models from.',
    ]);
  });

  it('should place a bottom-layer placeholder at its courtyard, flipped but not mirrored off it', async () => {
    const circuit = partOf('U1', {
      model_glb_url: 'https://parts.example.com/u1.glb',
      layer: 'bottom',
      position: { x: 6, y: 2, z: -0.8 },
      rotation: { x: 0, y: 180, z: 0 },
    }).map((element) =>
      element.type === 'pcb_component'
        ? { ...element, layer: 'bottom', rotation: 30 }
        : element.type === 'pcb_courtyard_rect'
          ? { ...element, center: { x: 5 + Math.cos(Math.PI / 6), y: 2 + Math.sin(Math.PI / 6) }, ccw_rotation: 30 }
          : element,
    );

    const { input } = await resolveModels(circuit, offline);

    // The courtyard sits 1 mm along the footprint's turned X: the body's centre is there, not reflected about the model.
    const cad = cadOf(input, 'U1');
    expect(parseGenericBodyUrl(String(cad['model_glb_url']))).toMatchObject({ width: 3.5, depth: 2.5, x: 0, y: 0 });
    const position = cad['position'] as { x: number; y: number; z: number };
    expect(position.x).toBeCloseTo(5 + Math.cos(Math.PI / 6), 2);
    expect(position.y).toBeCloseTo(2 + Math.sin(Math.PI / 6), 2);
    // Seated on its pads below the board.
    expect(position.z).toBe(-0.8 - padSurfaceHeight);
    // Core's bottom-layer convention: flipped about Y with the board-plane angle negated.
    expect(cad['rotation']).toEqual({ x: 0, y: 180, z: -30 });
  });

  it('should seat every part on its pads, outward from its own side, and leave unplaced or folded parts', async () => {
    const onBottom = (element: ResolverElement): ResolverElement =>
      element.type === 'pcb_component' ? { ...element, layer: 'bottom' } : element;
    const circuit = [
      ...partOf('TOP', { model_jscad: { type: 'cube' } }),
      // The side is the cad_component's layer, else its footprint's, as the converter reads it.
      ...partOf('BOT', { model_jscad: { type: 'cube' }, position: { x: 5, y: 2, z: -0.8 } }).map((element) =>
        onBottom(element),
      ),
      ...partOf('CAD', { model_jscad: { type: 'cube' }, layer: 'bottom', position: { x: 5, y: 2, z: -0.8 } }),
      ...partOf('FOLD', { model_jscad: { type: 'cube' }, is_on_folded_board: true }),
      { type: 'cad_component', cad_component_id: 'cad_FREE', position: { x: 0, y: 0, z: 5 } },
    ];

    const { input } = await resolveModels(circuit, offline);

    const heightOf = (name: string): unknown => (cadOf(input, name)['position'] as { z: number }).z;
    // On the pads' finish surface, where their walls end, rather than on the laminate face beside them.
    expect(heightOf('TOP')).toBe(0.8 + padSurfaceHeight);
    expect(heightOf('BOT')).toBe(-0.8 - padSurfaceHeight);
    expect(heightOf('CAD')).toBe(-0.8 - padSurfaceHeight);
    expect(heightOf('FOLD')).toBe(0.8);
    expect(heightOf('FREE')).toBe(5);
    // The handle's circuit JSON keeps core's placement.
    expect(circuit.find((element) => element['cad_component_id'] === 'cad_TOP')).toMatchObject({
      position: { z: 0.8 },
    });
  });

  it('should report each form with its reason, one warning per part, in circuit order', async () => {
    const circuit = [
      ...partOf('A', { model_wrl_url: `${cdn}/a.wrl` }),
      ...partOf('B', { model_stl_url: './b.stl' }),
      ...partOf('C', { model_gltf_url: `${cdn}/c.gltf` }, 'simple_test_point'),
      ...partOf('D', { model_step_url: 'http://modelcdn.tscircuit.com/d.step' }),
    ];

    const { input, issues } = await resolveModels(circuit, offline);

    expect(issues.map((issue) => reasonOf(issue))).toEqual([
      'unsupported-format',
      'unsupported-reference',
      'offline',
      'host-not-allowed',
    ]);
    expect(issues.map((issue) => issue.message.split(' ')[0])).toEqual(['A', 'B', 'C', 'D']);
    // A test point's model is replaced too: it was authored with a body.
    for (const name of ['A', 'B', 'C', 'D']) {
      expect(parseGenericBodyUrl(String(cadOf(input, name)['model_glb_url'])), name).toBeDefined();
    }
  });

  it('should hand the converter a stored model and an authored data: URL as local bytes, keeping only the reference it loads', async () => {
    const storedModel = vi.fn(async (): Promise<StoredModel> => ({ kind: 'stored', bytes: triangleBytes }));
    const circuit = [
      ...partOf('U1', { model_obj_url: `${cdn}/u1.obj`, model_step_url: `${cdn}/u1.step` }),
      ...partOf('U2', { model_obj_url: 'data:model/obj,v%200%200%200' }),
      ...partOf('U3', { model_glb_url: 'https://parts.example.com/u3.glb' }),
    ];

    const { input, issues, passThrough } = await resolveModels(circuit, { ...offline, storedModel });

    const stored = String(cadOf(input, 'U1')['model_obj_url']);
    expect(decodeDataUrl(stored)).toEqual({ bytes: triangleBytes, mediaType: 'model/obj' });
    expect(cadOf(input, 'U1')).not.toHaveProperty('model_step_url');
    expect(cadOf(input, 'U2')).toMatchObject({ model_obj_url: 'data:model/obj,v%200%200%200' });
    expect([...passThrough].sort()).toEqual(
      [normalizeModelUrl(stored), normalizeModelUrl('data:model/obj,v%200%200%200')].sort(),
    );
    // The store is asked only for admitted hosts.
    expect(storedModel).toHaveBeenCalledTimes(1);
    expect(issues.map((issue) => issue.message.split(' ')[0])).toEqual(['U3']);
  });

  it('should keep a data: URL offline too, and replace a reference an earlier conversion failed to load', async () => {
    const data = 'data:model/obj,v%200%200%200';
    const circuit = [...partOf('U1', { model_obj_url: data }), ...partOf('U2', { model_stl_url: `${cdn}/u2.stl` })];

    const first = await resolveModels(circuit, offline);
    expect(cadOf(first.input, 'U1')).toMatchObject({ model_obj_url: data });
    const retried = await resolveModels(circuit, {
      ...offline,
      failed: new Set([normalizeModelUrl(data), normalizeModelUrl(`${cdn}/u2.stl`)]),
    });

    expect(retried.passThrough.size).toBe(0);
    expect(retried.issues.map((issue) => issue.message)).toEqual([
      'U1 shows a placeholder body: its inline data: 3D model could not be loaded.',
      'U2 shows a placeholder body: its 3D model from modelcdn.tscircuit.com could not be loaded.',
    ]);
  });

  it('should report a store miss as offline and a failed download as load-failed with its cause', async () => {
    const storedModel = vi.fn(
      async ({ url }: { url: string }): Promise<StoredModel> =>
        url.endsWith('hit.obj')
          ? { kind: 'stored', bytes: triangleBytes }
          : url.endsWith('down.obj')
            ? { kind: 'failed', reason: 'timeout' }
            : { kind: 'missing' },
    );
    const circuit = [
      ...partOf('U1', { model_obj_url: `${cdn}/hit.obj` }),
      ...partOf('U2', { model_obj_url: `${cdn}/miss.obj` }),
      ...partOf('U3', { model_obj_url: `${cdn}/down.obj` }),
    ];

    const { input, issues } = await resolveModels(circuit, { ...offline, storedModel });

    expect(storedModel).toHaveBeenCalledWith({ url: `${cdn}/hit.obj`, format: 'obj' });
    expect(String(cadOf(input, 'U1')['model_obj_url'])).toMatch(/^data:model\/obj;base64,/u);
    expect(issues.map((issue) => reasonOf(issue))).toEqual(['offline', 'load-failed']);
    expect(issues[1]).toMatchObject({
      message:
        'U3 shows a placeholder body: its 3D model from modelcdn.tscircuit.com could not be loaded: the host did not answer in time.',
      details: { cause: 'timeout', components: ['U3'] },
    });
  });

  it('should keep pack models, JSCAD, footprinter strings and tau-models URLs local without warnings', async () => {
    const kicad = 'Package_SO/SOIC-8_3.9x4.9mm_P1.27mm';
    const circuit = [
      ...partOf('U1', { model_wrl_url: `${kicadFootprintCacheUrl}/${kicad}.wrl` }),
      ...partOf('U2', { model_jscad: { type: 'cube' } }),
      ...partOf('U3', { model_glb_url: 'tau-models:generic/plastic/1x1x1@0,0.glb' }),
      ...partOf('U4', {}),
    ];

    const { input, issues } = await resolveModels(circuit, offline);

    expect(cadOf(input, 'U1')).toMatchObject({ model_glb_url: `tau-models:kicad/${kicad}.glb` });
    expect(cadOf(input, 'U1')).not.toHaveProperty('model_wrl_url');
    expect(cadOf(input, 'U2')).toEqual(withOrigin(circuit[7]));
    expect(cadOf(input, 'U3')).toEqual(withOrigin(circuit[11]));
    // A part with no model at all gets a body from its courtyard, as before, without a warning.
    expect(parseGenericBodyUrl(String(cadOf(input, 'U4')['model_glb_url']))).toMatchObject({ width: 3.5 });
    expect(issues).toEqual([]);
  });

  it('should give a bodiless footprint string a generic body and one no-model warning naming the part and string', async () => {
    const circuit = [
      ...partOf('J1', { footprinter_string: 'usbmicro' }),
      ...partOf('J2', { footprinter_string: 'usbmicro' }),
      ...partOf('U2', { footprinter_string: 'usbmicro', model_jscad: { type: 'cube' } }),
      ...partOf('TP1', { footprinter_string: 'usbmicro' }, 'simple_test_point'),
    ];
    const bodiless = new Set(['cad_J1', 'cad_U2', 'cad_TP1']);

    const { input, issues } = await resolveModels(circuit, { ...offline, bodiless });

    // The courtyard less its excess, in the footprint's own frame; the footprint string stays for the handle.
    expect(parseGenericBodyUrl(String(cadOf(input, 'J1')['model_glb_url']))).toMatchObject({
      kind: 'package',
      width: 3.5,
      depth: 2.5,
    });
    expect(cadOf(input, 'J1')).toMatchObject({ footprinter_string: 'usbmicro' });
    // Not in the set, JSCAD, and copper only: as tscircuit made them, with their origin named.
    expect(cadOf(input, 'J2')).toEqual(withOrigin(circuit[7]));
    expect(cadOf(input, 'U2')).toEqual(withOrigin(circuit[11]));
    expect(cadOf(input, 'TP1')).toEqual(withOrigin(circuit[15]));
    expect(issues).toEqual([
      {
        message: 'J1 shows a generic body: tscircuit draws no 3D body for its footprint usbmicro.',
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
        details: {
          producer: 'tscircuit',
          kind: 'model-placeholder',
          reason: 'no-model',
          components: ['J1'],
          footprint: 'usbmicro',
        },
      },
    ]);
  });

  it('should read a kicad-mod-cache VRML model outside the pack through its STEP sibling, once that host is admitted', async () => {
    const wrl = `${kicadFootprintCacheUrl}/Synthetic_Library/Synthetic_Part.wrl`;
    const circuit = partOf('J1', { model_wrl_url: wrl });
    const storedModel = vi.fn(async (): Promise<StoredModel> => ({ kind: 'stored', bytes: triangleBytes }));

    const notAdmitted = await resolveModels(circuit, offline);
    const admitted = await resolveModels(circuit, {
      ...offline,
      isAdmittedUrl: admittedOf('kicad-mod-cache.tscircuit.com'),
      storedModel,
    });

    expect(notAdmitted.issues.map((issue) => reasonOf(issue))).toEqual(['host-not-allowed']);
    expect(storedModel).toHaveBeenCalledWith({
      url: `${kicadFootprintCacheUrl}/Synthetic_Library/Synthetic_Part.step`,
      format: 'step',
    });
    expect(String(cadOf(admitted.input, 'J1')['model_step_url'])).toMatch(/^data:model\/step;base64,/u);
    expect(cadOf(admitted.input, 'J1')).not.toHaveProperty('model_wrl_url');
    expect(admitted.issues).toEqual([]);
  });

  it('should place KiCad models in their footprint frame and check them, with downloaded models, after conversion', async () => {
    const kicad = 'Package_SO/SOIC-8_3.9x4.9mm_P1.27mm';
    const circuit = [
      ...partOf('U1', { model_step_url: `${kicadFootprintCacheUrl}/${kicad}.step` }),
      ...partOf('U2', { model_step_url: `${kicadFootprintCacheUrl}/Synthetic_Library/Synthetic_Part.step` }),
      ...partOf('U3', { model_obj_url: `${cdn}/hit.obj` }),
      ...partOf('U4', { model_obj_url: 'data:model/obj,v%200%200%200' }),
    ];
    const storedModel = vi.fn(async (): Promise<StoredModel> => ({ kind: 'stored', bytes: triangleBytes }));

    const { input, issues, alignmentChecked } = await resolveModels(circuit, {
      ...offline,
      isAdmittedUrl: admittedOf('kicad-mod-cache.tscircuit.com', 'modelcdn.tscircuit.com'),
      storedModel,
    });

    // The footprint origin, as @tscircuit/3d-viewer reads a KiCad model; the converter would centre the lead tips there.
    expect(cadOf(input, 'U1')).toMatchObject({
      model_glb_url: `tau-models:kicad/${kicad}.glb`,
      model_origin_position: { x: 0, y: 0, z: 0 },
    });
    expect(cadOf(input, 'U2')).toMatchObject({ model_origin_position: { x: 0, y: 0, z: 0 } });
    // Every model names its origin; an authored model without one keeps its own, as the viewer reads it.
    expect(cadOf(input, 'U3')).toMatchObject({ model_origin_position: { x: 0, y: 0, z: 0 } });
    expect(cadOf(input, 'U4')).toMatchObject({ model_origin_position: { x: 0, y: 0, z: 0 } });
    // KiCad models and downloads are checked against their copper; an inline model is the author's.
    expect([...alignmentChecked].toSorted()).toEqual(['cad_U1', 'cad_U2', 'cad_U3']);
    expect(issues).toEqual([]);
  });

  it('should keep an authored model origin and leave an inline model unchecked', async () => {
    const origin = { x: 1, y: 0, z: -2 };
    const circuit = partOf('U1', { model_obj_url: 'data:model/obj,v%200%200%200', model_origin_position: origin });

    const { input, alignmentChecked } = await resolveModels(circuit, offline);

    expect(cadOf(input, 'U1')['model_origin_position']).toEqual(origin);
    expect(alignmentChecked.size).toBe(0);
  });

  it('should give a part whose model was placed off its copper a placeholder body and a model-misaligned warning', async () => {
    const kicad = 'Package_SO/SOIC-8_3.9x4.9mm_P1.27mm';
    const circuit = partOf('U1', { model_step_url: `${kicadFootprintCacheUrl}/${kicad}.step` });

    const { input, issues, alignmentChecked } = await resolveModels(circuit, {
      ...offline,
      misaligned: new Map([['cad_U1', 1.27]]),
    });

    expect(parseGenericBodyUrl(String(cadOf(input, 'U1')['model_glb_url']))).toMatchObject({ width: 3.5 });
    expect(cadOf(input, 'U1')).not.toHaveProperty('model_step_url');
    expect(alignmentChecked.size).toBe(0);
    expect(issues).toEqual([
      {
        message:
          "U1 shows a placeholder body: its 3D model from kicad-mod-cache.tscircuit.com misses the part's pads and holes when placed on its footprint (by 1.27 mm).",
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
        details: {
          producer: 'tscircuit',
          kind: 'model-placeholder',
          reason: 'model-misaligned',
          components: ['U1'],
          host: 'kicad-mod-cache.tscircuit.com',
          format: 'step',
          url: `${kicadFootprintCacheUrl}/${kicad}.step`,
          residual: 1.27,
        },
      },
    ]);
  });
});

describe('project-file models', () => {
  const triangle = new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const reader = (files: Record<string, Uint8Array<ArrayBuffer>>) =>
    vi.fn(async (path: string) => files[path] as Uint8Array<ArrayBuffer> | undefined);

  it('should read a relative or root-relative model from the project and hand the converter a data: URL', async () => {
    const readProjectFile = reader({ 'models/part.obj': triangle });
    const circuit = [
      ...partOf('A', { model_obj_url: './models/part.obj' }),
      ...partOf('B', { model_obj_url: '/models/part.obj?v=2' }),
    ];

    const { input, issues } = await resolveModels(circuit, { ...offline, readProjectFile });

    expect(issues).toEqual([]);
    expect(readProjectFile.mock.calls.map(([path]) => path)).toEqual(['models/part.obj', 'models/part.obj']);
    for (const name of ['A', 'B']) {
      const url = String(cadOf(input, name)['model_obj_url']);
      expect(url.startsWith('data:'), name).toBe(true);
      expect(decodeDataUrl(url)?.bytes, name).toEqual(triangle);
    }
    // The handle keeps the reference as authored: only the converter input carries bytes.
    expect(circuit.find((element) => element['cad_component_id'] === 'cad_A')?.['model_obj_url']).toBe(
      './models/part.obj',
    );
  });

  it('should read a footprinter string that names a project model', async () => {
    const readProjectFile = reader({ 'part.stl': triangle });
    const circuit = partOf('A', { footprinter_string: './part.stl' });

    expect(modelReferenceOf(circuit[3]!)).toEqual({ format: 'stl', url: './part.stl' });
    const { input, issues } = await resolveModels(circuit, { ...offline, readProjectFile });

    expect(issues).toEqual([]);
    expect(String(cadOf(input, 'A')['model_stl_url']).startsWith('data:')).toBe(true);
  });

  it('should replace a missing project model with a placeholder and a missing-file warning', async () => {
    const circuit = partOf('A', { model_step_url: '/models/absent.step' });

    const { input, issues } = await resolveModels(circuit, { ...offline, readProjectFile: reader({}) });

    expect(issues.map((issue) => reasonOf(issue))).toEqual(['missing-file']);
    expect(issues[0]?.message).toContain('/models/absent.step');
    expect(parseGenericBodyUrl(String(cadOf(input, 'A')['model_glb_url']))).toBeDefined();
    expect(cadOf(input, 'A')).not.toHaveProperty('model_step_url');
  });

  it('should leave a project path unsupported without a project reader', async () => {
    const { issues } = await resolveModels(partOf('A', { model_obj_url: './part.obj' }), offline);

    expect(issues.map((issue) => reasonOf(issue))).toEqual(['unsupported-reference']);
  });
});
