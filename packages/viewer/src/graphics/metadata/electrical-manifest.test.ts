import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as electrical from '@taucad/electrical';
import { buildGltfComponentManifest, prepareGltfMetadata } from '#graphics/metadata/gltf-component-manifest.js';
import {
  createElectricalComponentManifest,
  electricalDocument,
  extractSvgElectrical,
  screenSvgElectrical,
  keepsElectricalId,
} from '#graphics/metadata/electrical-manifest.js';
import {
  electricalDocumentFixture,
  electricalDocumentText,
  glbWithElectrical,
  pcbSvgWithElectrical,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

const twentyMebibytes = 20 * 1024 * 1024;

/** Hostile documents (charter I4): each must leave the document absent with one warning. */
const hostileDocuments: ReadonlyArray<readonly [name: string, text: string]> = [
  ['a 20 MiB document', electricalDocumentText({ producer: { name: 'x'.repeat(twentyMebibytes) } })],
  [
    'a __proto__ id',
    electricalDocumentText({ nets: [{ id: '__proto__', name: 'GND' }, ...electricalDocumentFixture.nets.slice(1)] }),
  ],
  ['a newer version', electricalDocumentText({ schemaVersion: 2 })],
  ['text that is not JSON', '{"schemaVersion":1,'],
];

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const svgRoot = (content: string): Element => new DOMParser().parseFromString(content, 'image/svg+xml').documentElement;

describe('the GLB carrier', () => {
  it('attaches the admitted document to the manifest, beside the parts the topology names', () => {
    const manifest = buildGltfComponentManifest(glbWithElectrical(electricalDocumentText()));
    const document = electricalDocument(manifest);

    expect(document?.components.map(({ id }) => id)).toEqual(['component:u1', 'component:j1']);
    expect(document?.components.every(({ id }) => manifest.nodesById[id] !== undefined)).toBe(true);
    expect(prepareGltfMetadata(glbWithElectrical(electricalDocumentText())).manifest.electrical).toBeDefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a GLB without the extension as an ordinary model, silently', () => {
    const manifest = buildGltfComponentManifest(glbWithElectrical(undefined));

    expect(manifest.electrical).toBeUndefined();
    expect(Object.keys(manifest.nodesById)).toEqual(['component:u1', 'component:j1', 'root']);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<readonly [name: string, value: unknown]>([
    ['null', null],
    ['a number', 7],
    ['a string', 'TAU_electrical'],
    ['an array', [0]],
  ])('keeps the model and drops an extension that is %s with one warning, from either builder', (_name, value) => {
    const glb = glbWithElectrical(electricalDocumentText(), { value });
    const manifest = buildGltfComponentManifest(glb);

    expect(manifest.electrical).toBeUndefined();
    expect(Object.keys(manifest.nodesById)).toEqual(['component:u1', 'component:j1', 'root']);
    expect(manifest.nodesById['component:u1']?.name).toBe('U1');
    expect(warn).toHaveBeenCalledOnce();

    const prepared = prepareGltfMetadata(glb).manifest;
    expect(prepared.electrical).toBeUndefined();
    expect(prepared.nodesById['component:j1']?.name).toBe('J1');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it.each(hostileDocuments)('keeps the model and drops %s with one warning', (_name, text) => {
    const manifest = buildGltfComponentManifest(glbWithElectrical(text));

    expect(manifest.electrical).toBeUndefined();
    expect(manifest.nodesById['component:u1']?.name).toBe('U1');
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('the SVG carrier', () => {
  it('admits the block and removes it from the drawing', () => {
    const root = svgRoot(pcbSvgWithElectrical(electricalDocumentText()));

    expect(extractSvgElectrical(root, { heldMarkup: false })?.nets.map(({ name }) => name)).toEqual(['GND', 'U1.2']);
    expect(root.querySelector('metadata')).toBeNull();
    expect(root.querySelector('path')).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves a plain SVG alone without a warning', () => {
    const root = svgRoot('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L1 1"/></svg>');

    expect(extractSvgElectrical(root, { heldMarkup: false })).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<readonly [name: string, content: string]>([
    ...hostileDocuments.map(([name, text]) => [name, pcbSvgWithElectrical(text)] as const),
    ['a root of another major', pcbSvgWithElectrical(electricalDocumentText(), '2')],
    ['markup in a net name', pcbSvgWithElectrical(electricalDocumentText().replace('"GND"}', '"<b>GND</b>"}'))],
    [
      'markup in a second block after a safe one',
      pcbSvgWithElectrical(electricalDocumentText()).replace(
        '</metadata>',
        '</metadata><metadata data-tau-electrical="application/json">{"name":"<img src=x onerror=alert(1)>"}</metadata>',
      ),
    ],
  ])('drops %s with one warning and removes the block', (_name, content) => {
    const screened = screenSvgElectrical(content);
    const root = svgRoot(screened.content);

    expect(extractSvgElectrical(root, screened)).toBeUndefined();
    expect(root.querySelector('metadata')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('cuts every block that holds markup and keeps the safe ones and the drawing', () => {
    const safe = `<metadata data-tau-electrical="application/json">${electricalDocumentText()}</metadata>`;
    const hostile = '<metadata data-tau-electrical="application/json">{"name":"<img src=x>"}</metadata>';
    const content = pcbSvgWithElectrical(electricalDocumentText()).replace(
      '</metadata>',
      `</metadata>${hostile}${hostile}`,
    );
    const screened = screenSvgElectrical(content);

    expect(screened.heldMarkup).toBe(true);
    expect(screened.content).toBe(content.replace(`${hostile}${hostile}`, ''));
    expect(screened.content).toContain(safe);
    expect(screenSvgElectrical(pcbSvgWithElectrical(electricalDocumentText()))).toEqual({
      content: pcbSvgWithElectrical(electricalDocumentText()),
      heldMarkup: false,
    });
  });

  it('reads an escaped net name and a selector-breaking layer id as plain data', () => {
    const hostileLayer = 'layer:top"],svg{display:none}';
    const text = electricalDocumentText({
      nets: [{ id: 'net:GND', name: '<img src=x onerror=alert(1)>' }, electricalDocumentFixture.nets[1]],
    })
      .replaceAll('"layer:top"', JSON.stringify(hostileLayer))
      // The canonical serialization's escapes: no tag can appear in the block's text.
      .replaceAll('<', String.raw`\u003c`)
      .replaceAll('>', String.raw`\u003e`);
    const root = svgRoot(pcbSvgWithElectrical(text));
    const document = extractSvgElectrical(root, { heldMarkup: false });

    expect(document?.nets[0]?.name).toBe('<img src=x onerror=alert(1)>');
    expect(document?.boards[0]?.layers[0]?.id).toBe(hostileLayer);
    // Nothing of the document reached the drawing's markup.
    expect(root.outerHTML).not.toContain('onerror');
    expect(root.querySelector('style, img')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('createElectricalComponentManifest', () => {
  it('lists the parts by designator and declares no hide, isolate, opacity or focus capability', () => {
    const root = svgRoot(pcbSvgWithElectrical(electricalDocumentText()));
    const document = extractSvgElectrical(root, { heldMarkup: false })!;
    const manifest = createElectricalComponentManifest(document, { sourceFile: 'board.tsx', geometryHash: 'svg-1' });

    expect(manifest.nodeOrder).toEqual(['root', 'component:u1', 'component:j1']);
    expect(manifest.nodesById['component:u1']).toMatchObject({
      name: 'U1',
      kind: 'part',
      reference: { filePath: 'board.tsx', componentId: 'component:u1', geometryHash: 'svg-1' },
    });
    for (const node of Object.values(manifest.nodesById)) {
      expect(node.capabilities).toMatchObject({
        canHide: false,
        canIsolate: false,
        canAdjustOpacity: false,
        canFocus: false,
      });
    }
    expect(electricalDocument(manifest)).toBe(document);
  });
});

describe('electricalDocument and keepsElectricalId', () => {
  const glbManifest = (text = electricalDocumentText()) => buildGltfComponentManifest(glbWithElectrical(text));
  const svgManifest = (text = electricalDocumentText()) => {
    const root = svgRoot(pcbSvgWithElectrical(text));
    return createElectricalComponentManifest(extractSvgElectrical(root, { heldMarkup: false })!);
  };

  it('reads back only a document the viewer admitted', () => {
    const manifest = glbManifest();

    expect(electricalDocument({ electrical: { schemaVersion: 1, units: { length: 'mm', angle: 'deg' } } })).toBe(
      undefined,
    );
    expect(electricalDocument(structuredClone(manifest))).toBeUndefined();
    expect(electricalDocument(manifest)).toBeDefined();
  });

  it('compares the documents of a manifest pair once, however many ids it is asked about', () => {
    const serialize = vi.spyOn(electrical, 'serializeElectrical');
    const [glb, svg] = [glbManifest(), svgManifest()];
    const net = electricalDocument(glb)!.nets[1]!.id;

    for (let index = 0; index < 10; index++) {
      expect(keepsElectricalId(net, { previous: glb, next: svg })).toBe(true);
    }
    expect(serialize).toHaveBeenCalledTimes(2);
  });

  it('keeps an evaluation-scoped id across carriers of one evaluation, and drops it after a new one (I11)', () => {
    const glb = glbManifest();
    const trace = electricalDocument(glb)!.traces[0]!.id;
    const pad = electricalDocument(glb)!.pads[0]!.id;
    const next = glbManifest(electricalDocumentText({ producer: { name: 'next evaluation' } }));

    expect(keepsElectricalId(trace, { previous: glb, next: svgManifest() })).toBe(true);
    expect(keepsElectricalId(trace, { previous: glb, next })).toBe(false);
    expect(keepsElectricalId(pad, { previous: glb, next })).toBe(true);
    expect(keepsElectricalId(pad, { previous: glb, next: glbManifest(electricalDocumentText({ pads: [] })) })).toBe(
      false,
    );
  });
});
