import { describe, expect, it } from 'vitest';
import { admitElectrical } from '#admission.js';
import { serializeElectrical } from '#serialize.js';
import { boardFixture, fixtureWith } from '#testing/payload.fixture.js';
import type { AdmitElectricalOutcome, ElectricalIssue, ElectricalIssueCode } from '#types.js';

const issuesOf = (outcome: AdmitElectricalOutcome): readonly ElectricalIssue[] =>
  outcome.status === 'invalid' ? outcome.issues : [];

const codesOf = (outcome: AdmitElectricalOutcome): ElectricalIssueCode[] => issuesOf(outcome).map(({ code }) => code);

describe('admitElectrical', () => {
  it('admits the fixture from text and from bytes, unchanged', () => {
    const text = serializeElectrical(boardFixture);
    const fromText = admitElectrical(text);
    const fromBytes = admitElectrical(new TextEncoder().encode(text));

    expect(fromText).toEqual({ status: 'admitted', payload: boardFixture, warnings: [] });
    expect(fromBytes).toEqual(fromText);
  });

  it('ignores an unknown field at every level', () => {
    const text = fixtureWith(['pads', 0, 'futureField'], { anything: true });
    const outcome = admitElectrical(text.replace('{', '{"futureTopLevel":[1,2],'));

    expect(outcome).toEqual({ status: 'admitted', payload: boardFixture, warnings: [] });
  });

  it('reads null optional strings and holes as absent', () => {
    const outcome = admitElectrical(fixtureWith(['components', 1, 'value'], null));
    const withHole = admitElectrical(fixtureWith(['pads', 0, 'hole'], null));
    const nullVersion = admitElectrical(fixtureWith(['producer', 'version'], null));

    expect(outcome.status).toBe('admitted');
    expect(withHole.status).toBe('admitted');
    expect(nullVersion).toMatchObject({ status: 'admitted', payload: { producer: { name: 'fixture' } } });
  });

  it('admits a document with no producer and no objects', () => {
    const outcome = admitElectrical(
      '{"schemaVersion":1,"units":{"length":"mm","angle":"deg"},"boards":[],"nets":[],"components":[],"pads":[],"traces":[],"vias":[],"pours":[],"markers":[]}',
    );

    expect(outcome).toMatchObject({ status: 'admitted', payload: { boards: [] } });
  });

  it('returns UNSUPPORTED_SCHEMA for schemaVersion 2 and for a missing version', () => {
    expect(admitElectrical(fixtureWith(['schemaVersion'], 2))).toEqual({
      status: 'invalid',
      issues: [
        {
          code: 'UNSUPPORTED_SCHEMA',
          path: '$.schemaVersion',
          message: 'Electrical schemaVersion 2 is not supported; this reader understands 1.',
          recovery: 'Upgrade the reader, or have the producer write schemaVersion 1.',
        },
      ],
    });
    expect(codesOf(admitElectrical(fixtureWith(['schemaVersion'], undefined)))).toEqual(['UNSUPPORTED_SCHEMA']);
  });

  it('returns TOO_LARGE before parsing, for text and bytes', () => {
    const text = serializeElectrical(boardFixture);

    expect(codesOf(admitElectrical(`${text}not json`, { maxBytes: 10 }))).toEqual(['TOO_LARGE']);
    expect(codesOf(admitElectrical(new TextEncoder().encode(text), { maxBytes: 10 }))).toEqual(['TOO_LARGE']);
  });

  it('measures text in UTF-8 bytes, as its encoded bytes are measured', () => {
    // Each '界' is one UTF-16 unit and three UTF-8 bytes; '𝄞' is two units and four bytes. The canonical text escapes
    // them, but a carrier may hold any JSON text.
    const text = JSON.stringify({ ...boardFixture, producer: { name: '界'.repeat(100) + '𝄞' } });
    const bytes = new TextEncoder().encode(text).byteLength;

    expect(bytes).toBeGreaterThan(text.length);
    expect(codesOf(admitElectrical(text, { maxBytes: bytes - 1 }))).toEqual(['TOO_LARGE']);
    expect(codesOf(admitElectrical(new TextEncoder().encode(text), { maxBytes: bytes - 1 }))).toEqual(['TOO_LARGE']);
    expect(admitElectrical(text, { maxBytes: bytes }).status).toBe('admitted');
    expect(admitElectrical(text, { maxBytes: text.length }).status).toBe('invalid');
  });

  it('returns MALFORMED_JSON for invalid JSON and invalid UTF-8', () => {
    expect(codesOf(admitElectrical('{"schemaVersion":'))).toEqual(['MALFORMED_JSON']);
    expect(codesOf(admitElectrical(new Uint8Array([0x7b, 0xff, 0x7d])))).toEqual(['MALFORMED_JSON']);
  });

  it('returns INVALID_SHAPE for a value that is not an object', () => {
    expect(issuesOf(admitElectrical('[1]'))).toMatchObject([{ code: 'INVALID_SHAPE', path: '$' }]);
    expect(issuesOf(admitElectrical('null'))).toMatchObject([{ code: 'INVALID_SHAPE', path: '$' }]);
  });

  it('returns TOO_MANY above the object limit', () => {
    expect(codesOf(admitElectrical(serializeElectrical(boardFixture), { maxObjects: 5 }))).toEqual(['TOO_MANY']);
    expect(admitElectrical(serializeElectrical(boardFixture), { maxObjects: 18 }).status).toBe('admitted');
    expect(codesOf(admitElectrical(serializeElectrical(boardFixture), { maxObjects: 17 }))).toEqual(['TOO_MANY']);
  });

  it('counts collections that are not arrays as empty before reporting their shape', () => {
    expect(issuesOf(admitElectrical(fixtureWith(['vias'], 'none')))).toMatchObject([
      { code: 'INVALID_SHAPE', path: '$.vias' },
    ]);
  });

  it.each([
    ['units are not millimetres', ['units', 'length'], 'mil', 'INVALID_UNIT', '$.units'],
    ['units are missing', ['units'], undefined, 'INVALID_UNIT', '$.units'],
    ['a duplicate pad id', ['pads', 1, 'id'], 'pad:u1.1', 'DUPLICATE_ID', '$.pads[1].id'],
    [
      'a duplicate layer id',
      ['boards', 0, 'layers', 1, 'id'],
      'layer:top-silkscreen',
      'DUPLICATE_ID',
      '$.boards[0].layers[1].id',
    ],
    [
      'a duplicate board id',
      ['boards', 1],
      { id: 'board:0', outline: [], thickness: 1, layers: [] },
      'DUPLICATE_ID',
      '$.boards[1].id',
    ],
    ['a dangling pad net', ['pads', 0, 'net'], 'net:VCC', 'UNKNOWN_REFERENCE', '$.pads[0].net'],
    ['a dangling trace net', ['traces', 0, 'net'], 'net:VCC', 'UNKNOWN_REFERENCE', '$.traces[0].net'],
    ['a dangling pad component', ['pads', 0, 'component'], 'component:u9', 'UNKNOWN_REFERENCE', '$.pads[0].component'],
    ['a dangling pad layer', ['pads', 0, 'layers', 0], 'layer:inner9', 'UNKNOWN_REFERENCE', '$.pads[0].layers[0]'],
    ['a dangling trace layer', ['traces', 0, 'layer'], 'layer:inner9', 'UNKNOWN_REFERENCE', '$.traces[0].layer'],
    ['a dangling via layer', ['vias', 0, 'layers', 1], 'layer:inner9', 'UNKNOWN_REFERENCE', '$.vias[0].layers[1]'],
    ['a dangling pour layer', ['pours', 0, 'layer'], 'layer:inner9', 'UNKNOWN_REFERENCE', '$.pours[0].layer'],
    ['a dangling marker layer', ['markers', 0, 'layer'], 'layer:inner9', 'UNKNOWN_REFERENCE', '$.markers[0].layer'],
    ['a dangling component board', ['components', 1, 'board'], 'board:9', 'UNKNOWN_REFERENCE', '$.components[1].board'],
    ['an odd-length trace', ['traces', 0, 'points'], [1, 2, 3], 'ODD_COORDINATES', '$.traces[0].points'],
    ['an odd-length outline ring', ['boards', 0, 'outline', 1], [0, 0, 1], 'ODD_COORDINATES', '$.boards[0].outline[1]'],
    ['an odd-length pour ring', ['pours', 0, 'rings', 0], [0], 'ODD_COORDINATES', '$.pours[0].rings[0]'],
    ['a negative width', ['traces', 0, 'width'], -1, 'INVALID_NUMBER', '$.traces[0].width'],
    ['a negative pad size', ['pads', 0, 'shape', 'size'], [-1, 1], 'INVALID_NUMBER', '$.pads[0].shape.size'],
    ['an id without its prefix', ['pads', 0, 'id'], 'u1.1', 'INVALID_ID', '$.pads[0].id'],
    ['a net id where a component id belongs', ['pads', 0, 'component'], 'net:GND', 'INVALID_ID', '$.pads[0].component'],
    ['a bare prefix', ['nets', 0, 'id'], 'net:', 'INVALID_ID', '$.nets[0].id'],
    ['a marker ref of no known kind', ['markers', 0, 'refs', 0], 'marker:0', 'INVALID_ID', '$.markers[0].refs[0]'],
    ['a shape type that is not a string', ['pads', 0, 'shape', 'type'], 1, 'INVALID_SHAPE', '$.pads[0].shape.type'],
    ['a shape without a type', ['pads', 0, 'shape', 'type'], undefined, 'INVALID_SHAPE', '$.pads[0].shape.type'],
    ['a component without a side', ['components', 0, 'side'], undefined, 'INVALID_SHAPE', '$.components[0].side'],
    ['a component kind that is not a string', ['components', 0, 'kind'], 3, 'INVALID_SHAPE', '$.components[0].kind'],
    ['a pad without a component', ['pads', 0, 'component'], undefined, 'INVALID_ID', '$.pads[0].component'],
    ['a trace without a layer', ['traces', 0, 'layer'], undefined, 'INVALID_ID', '$.traces[0].layer'],
    ['a missing collection', ['markers'], undefined, 'INVALID_SHAPE', '$.markers'],
    ['a collection item that is not an object', ['nets', 0], 'GND', 'INVALID_SHAPE', '$.nets[0]'],
    ['a point with three values', ['vias', 0, 'at'], [1, 2, 3], 'INVALID_SHAPE', '$.vias[0].at'],
    ['a string coordinate', ['vias', 0, 'at'], ['1', 2], 'INVALID_SHAPE', '$.vias[0].at[0]'],
    ['a string where an array belongs', ['traces', 0, 'points'], 'none', 'INVALID_SHAPE', '$.traces[0].points'],
    ['a ring list that is not an array', ['pours', 0, 'rings'], 'none', 'INVALID_SHAPE', '$.pours[0].rings'],
    ['a layer list that is not an array', ['pads', 0, 'layers'], 'layer:top', 'INVALID_SHAPE', '$.pads[0].layers'],
    ['an invalid id in a layer list', ['vias', 0, 'layers', 0], 'top', 'INVALID_ID', '$.vias[0].layers[0]'],
    ['a number where a name belongs', ['nets', 0, 'name'], 7, 'INVALID_SHAPE', '$.nets[0].name'],
    ['a number where an optional string belongs', ['components', 0, 'mpn'], 7, 'INVALID_SHAPE', '$.components[0].mpn'],
    [
      'a non-string source entry',
      ['components', 0, 'source', 'circuitJsonId'],
      3,
      'INVALID_SHAPE',
      '$.components[0].source.circuitJsonId',
    ],
    [
      'a source that is not an object',
      ['components', 0, 'source'],
      'pcb_component_3',
      'INVALID_SHAPE',
      '$.components[0].source',
    ],
    ['a hole that is not an object', ['pads', 2, 'hole'], true, 'INVALID_SHAPE', '$.pads[2].hole'],
    ['a hole without plating', ['pads', 2, 'hole', 'plated'], 'yes', 'INVALID_SHAPE', '$.pads[2].hole.plated'],
    ['a hole with a bad size', ['pads', 2, 'hole', 'size'], [1], 'INVALID_SHAPE', '$.pads[2].hole.size'],
    ['a shape that is not an object', ['pads', 1, 'shape'], 'circle', 'INVALID_SHAPE', '$.pads[1].shape'],
    [
      'a circle without a diameter',
      ['pads', 1, 'shape', 'diameter'],
      undefined,
      'INVALID_SHAPE',
      '$.pads[1].shape.diameter',
    ],
    [
      'a rect with a string rotation',
      ['pads', 0, 'shape', 'rotation'],
      '0',
      'INVALID_SHAPE',
      '$.pads[0].shape.rotation',
    ],
    ['a rect without a centre', ['pads', 0, 'shape', 'at'], undefined, 'INVALID_SHAPE', '$.pads[0].shape.at'],
    ['a polygon without rings', ['pads', 2, 'shape', 'rings'], undefined, 'INVALID_SHAPE', '$.pads[2].shape.rings'],
    ['a producer that is not an object', ['producer'], 'fixture', 'INVALID_SHAPE', '$.producer'],
    ['a producer without a name', ['producer', 'name'], undefined, 'INVALID_SHAPE', '$.producer.name'],
    ['a producer with a numeric version', ['producer', 'version'], 1, 'INVALID_SHAPE', '$.producer.version'],
    [
      'a layer kind that is not a string',
      ['boards', 0, 'layers', 0, 'kind'],
      3,
      'INVALID_SHAPE',
      '$.boards[0].layers[0].kind',
    ],
    [
      'a layer side that is not a string',
      ['boards', 0, 'layers', 0, 'side'],
      3,
      'INVALID_SHAPE',
      '$.boards[0].layers[0].side',
    ],
    ['a marker severity that is not a string', ['markers', 0, 'severity'], 3, 'INVALID_SHAPE', '$.markers[0].severity'],
    ['marker refs that are not an array', ['markers', 0, 'refs'], 'pad:u1.1', 'INVALID_SHAPE', '$.markers[0].refs'],
    ['a marker without a message', ['markers', 0, 'message'], undefined, 'INVALID_SHAPE', '$.markers[0].message'],
    ['a board without a thickness', ['boards', 0, 'thickness'], undefined, 'INVALID_SHAPE', '$.boards[0].thickness'],
    ['a via without a drill', ['vias', 0, 'drill'], undefined, 'INVALID_SHAPE', '$.vias[0].drill'],
    ['a pour without an id', ['pours', 0, 'id'], undefined, 'INVALID_ID', '$.pours[0].id'],
    [
      'a component without a rotation',
      ['components', 0, 'rotation'],
      undefined,
      'INVALID_SHAPE',
      '$.components[0].rotation',
    ],
  ] as const)('rejects %s', (...[, path, value, code, issuePath]) => {
    const outcome = admitElectrical(fixtureWith(path, value));

    expect(issuesOf(outcome)).toContainEqual(expect.objectContaining({ code, path: issuePath }));
    expect(issuesOf(outcome).every(({ message, recovery }) => message.length > 0 && recovery.length > 0)).toBe(true);
  });

  it('returns INVALID_NUMBER for a non-finite coordinate', () => {
    const text = fixtureWith(['traces', 0, 'points', 1], 424_242).replace('424242', '1e999');

    expect(issuesOf(admitElectrical(text))).toEqual([
      expect.objectContaining({ code: 'INVALID_NUMBER', path: '$.traces[0].points[1]' }),
    ]);
  });

  it('reports an object on a board when the document has no boards', () => {
    const text = fixtureWith(['boards'], []);

    expect(issuesOf(admitElectrical(text))).toContainEqual(
      expect.objectContaining({ code: 'UNKNOWN_REFERENCE', path: '$.traces[0].board' }),
    );
  });

  it('degrades unknown labels with a warning', () => {
    const kind = admitElectrical(fixtureWith(['boards', 0, 'layers', 1, 'kind'], 'plating'));
    const side = admitElectrical(fixtureWith(['boards', 0, 'layers', 1, 'side'], 'middle'));
    const severity = admitElectrical(fixtureWith(['markers', 0, 'severity'], 'fatal'));
    const componentSide = admitElectrical(fixtureWith(['components', 0, 'side'], 'inner'));

    expect(kind.status === 'admitted' && kind.payload.boards[0]?.layers[1]?.kind).toBe('unknown');
    expect(kind).toMatchObject({ warnings: [{ code: 'UNKNOWN_VALUE', path: '$.boards[0].layers[1].kind' }] });
    expect(side.status === 'admitted' && side.payload.boards[0]?.layers[1]).toEqual({
      id: 'layer:top',
      name: 'Top copper',
      kind: 'copper',
    });
    expect(severity).toMatchObject({
      status: 'admitted',
      payload: { markers: [{ severity: 'unknown' }] },
      warnings: [{ code: 'UNKNOWN_VALUE', path: '$.markers[0].severity' }],
    });
    expect(componentSide).toMatchObject({
      status: 'admitted',
      payload: { components: [{ side: 'unknown' }, { side: 'bottom' }] },
      warnings: [{ code: 'UNKNOWN_VALUE', path: '$.components[0].side' }],
    });
  });

  it('keeps a pad of unknown shape type, without copper, and warns', () => {
    const outcome = admitElectrical(fixtureWith(['pads', 0, 'shape'], { type: 'oval', at: [0, 0], size: [1, 2] }));

    expect(outcome).toMatchObject({
      status: 'admitted',
      warnings: [{ code: 'UNKNOWN_VALUE', path: '$.pads[0].shape.type' }],
    });
    expect(outcome.status === 'admitted' && outcome.payload.pads[0]).toEqual({
      ...boardFixture.pads[0],
      shape: { type: 'unknown' },
    });
  });

  it('reads the unknown values a reader may itself have written without a warning', () => {
    const shape = admitElectrical(fixtureWith(['pads', 0, 'shape'], { type: 'unknown' }));
    const severity = admitElectrical(fixtureWith(['markers', 0, 'severity'], 'unknown'));

    expect(shape).toMatchObject({ status: 'admitted', warnings: [] });
    expect(severity).toMatchObject({ status: 'admitted', warnings: [] });
  });

  it('drops a dangling marker ref with a warning', () => {
    const outcome = admitElectrical(fixtureWith(['markers', 0, 'refs', 1], 'via:99'));

    expect(outcome).toMatchObject({
      status: 'admitted',
      payload: { markers: [{ refs: ['pad:u1.1'] }] },
      warnings: [{ code: 'DROPPED_REFERENCE', path: '$.markers[0].refs[1]' }],
    });
  });

  it('accepts every referable kind in marker refs', () => {
    const references = ['component:u1', 'pad:u1.1', 'net:GND', 'trace:0', 'via:0', 'pour:0'];

    expect(admitElectrical(fixtureWith(['markers', 0, 'refs'], references))).toMatchObject({
      status: 'admitted',
      payload: { markers: [{ refs: references }] },
      warnings: [],
    });
  });

  it('admits a rect with no rotation or radius and a marker with no layer', () => {
    const rect = admitElectrical(fixtureWith(['pads', 0, 'shape'], { type: 'rect', at: [0, 0], size: [1, 1] }));
    const marker = admitElectrical(fixtureWith(['markers', 0, 'layer'], undefined));

    expect(rect.status === 'admitted' && rect.payload.pads[0]?.shape).toEqual({
      type: 'rect',
      at: [0, 0],
      size: [1, 1],
    });
    expect(marker.status === 'admitted' && marker.payload.markers[0]?.layer).toBeUndefined();
  });

  it('accepts a pad on a component that names its board', () => {
    expect(admitElectrical(fixtureWith(['pads', 2, 'component'], 'component:j1')).status).toBe('admitted');
  });
});
