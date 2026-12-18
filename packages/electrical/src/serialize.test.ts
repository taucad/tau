import { describe, expect, it } from 'vitest';
import { serializeElectrical } from '#serialize.js';
import { boardFixture } from '#testing/payload.fixture.js';
import type { TauElectricalPayload } from '#types.js';

describe('serializeElectrical', () => {
  it('writes ASCII only, with no raw <, > or &', () => {
    const text = serializeElectrical(boardFixture);

    expect(text).toMatch(/^[\u0020-\u007E]+$/u);
    expect(text).not.toMatch(/[<>&]/u);
    expect(text).toContain(String.raw`10 \u00b5F`);
    expect(text).toContain(String.raw`U1.GPIO7 \u003c\u0026\u003e`);
  });

  it('parses back to an equal value', () => {
    expect(JSON.parse(serializeElectrical(boardFixture))).toEqual(boardFixture);
  });

  it('is unchanged by a second serialize', () => {
    const once = serializeElectrical(boardFixture);
    const twice = serializeElectrical(JSON.parse(once) as TauElectricalPayload);

    expect(twice).toBe(once);
  });

  it('depends on the value, not on key order', () => {
    const { schemaVersion, units, ...rest } = boardFixture;
    const reordered = { ...rest, units, schemaVersion } satisfies TauElectricalPayload;

    expect(serializeElectrical(reordered)).toBe(serializeElectrical(boardFixture));
    expect(serializeElectrical(boardFixture).startsWith('{"boards":[{"id":"board:0","layers":')).toBe(true);
  });

  it('escapes astral characters as surrogate pairs and control characters', () => {
    const payload = { ...boardFixture, nets: boardFixture.nets.map((net) => ({ ...net, name: '⚡😀\u0007\u007F' })) };
    const text = serializeElectrical(payload);

    expect(text).toContain(String.raw`\u26a1\ud83d\ude00\u0007\u007f`);
    expect(JSON.parse(text)).toEqual(payload);
  });

  it('omits undefined properties and writes undefined array items as null', () => {
    const payload = { ...boardFixture, producer: { name: 'p', version: undefined } };
    const sparse = {
      ...boardFixture,
      traces: boardFixture.traces.map((trace) => ({ ...trace, points: [1, undefined, 2, 3] })),
    };

    expect(serializeElectrical(payload)).toContain('"producer":{"name":"p"}');
    expect(serializeElectrical(sparse as unknown as TauElectricalPayload)).toContain('"points":[1,null,2,3]');
  });

  it('writes booleans, null and negative zero as JSON does', () => {
    const payload = { ...boardFixture, extra: [true, false, null, -0] } as unknown as TauElectricalPayload;

    expect(serializeElectrical(payload)).toContain('"extra":[true,false,null,0]');
  });

  it('refuses a non-finite number and a non-JSON value with their path', () => {
    const infinite = {
      ...boardFixture,
      traces: boardFixture.traces.map((trace) => ({ ...trace, width: Number.POSITIVE_INFINITY })),
    };
    const withFunction = { ...boardFixture, extra: () => 1 } as unknown as TauElectricalPayload;

    expect(() => serializeElectrical(infinite)).toThrow('Cannot serialize Infinity at $.traces[0].width');
    expect(() => serializeElectrical(withFunction)).toThrow('Cannot serialize a function at $.extra');
  });
});
