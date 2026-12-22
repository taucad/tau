import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { renderBreadboardView } from '#engine/breadboard-view.js';

type Element = { type: string } & Record<string, unknown>;

const fixture = (name: string): Element[] =>
  (
    JSON.parse(readFileSync(new URL(`../fixtures/breadboard/${name}.json`, import.meta.url), 'utf8')) as {
      circuitJson: Element[];
    }
  ).circuitJson;

const rootTag = (svg: string): string => svg.slice(0, svg.indexOf('>'));

/** The SVG of one part's group, by designator. */
const partSvg = (svg: string, name: string): string => {
  const start = svg.indexOf(`<g class="bb-part" data-component="${name}"`);
  return start === -1 ? '' : svg.slice(start, svg.indexOf('<g class="bb-part"', start + 1));
};

describe('breadboard view', () => {
  it('should declare its scale in millimetres with physical strokes, as the PCB view does', () => {
    const { svg } = renderBreadboardView(fixture('led'));
    const root = rootTag(svg);
    expect(root).toContain('data-stroke-scaling="physical"');
    expect(root).toContain('data-tau-breadboard="BB400"');
    const matrix = /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(root)?.[1]?.split(',').map(Number);
    expect(matrix?.slice(0, 4)).toEqual([10, 0, 0, 10]);
  });

  it('should draw every tie point of the board', () => {
    const holes = (svg: string): number =>
      [...svg.matchAll(/<path class="bb-holes" d="([^"]+)"/gu)].flatMap(([, d]) => d!.match(/M/gu) ?? []).length;
    expect(holes(renderBreadboardView(fixture('led')).svg)).toBe(400);
    expect(holes(renderBreadboardView(fixture('jst-programmer')).svg)).toBe(1660);
  });

  it('should draw nothing the viewer sanitizer strips, so every part, wire and hole survives in the browser', () => {
    // DOMPurify's SVG profile removes <use>, <symbol> and filter primitives; an element whose filter lost its
    // primitives is not painted at all, which once left only the labels on screen.
    for (const name of ['led', 'blinker555', 'transistor', 'mcu', 'jst-programmer']) {
      const { svg } = renderBreadboardView(fixture(name));
      expect(svg).not.toMatch(/<(use|symbol|filter|fe[A-Z]\w*|foreignObject|image)\b/u);
      expect(svg).not.toMatch(/\bfilter="/u);
      expect(svg).not.toMatch(/href=/u);
    }
  });

  it("should paint a resistor's IEC 60062 code: 470 Ω is yellow, violet, brown, gold", () => {
    const resistor = partSvg(renderBreadboardView(fixture('led')).svg, 'R1');
    const bands = [...resistor.matchAll(/<rect [^>]*width="0\.55"[^>]*fill="(#[\da-f]{6})"/gu)].map(([, fill]) => fill);
    expect(bands).toEqual(['#f2d01c', '#7b3fa1', '#6e3b1f', '#b8902f']);
  });

  it('should print a DIP with its part number and a ceramic capacitor with its picofarad code', () => {
    const { svg } = renderBreadboardView(fixture('blinker555'));
    expect(partSvg(svg, 'U1')).toContain('>NE555P<');
    // 10 nF is 10 × 10^3 pF: "103".
    expect(partSvg(svg, 'C2')).toContain('>103<');
    expect(partSvg(svg, 'C1')).toContain('data-kind="electrolytic"');
  });

  it('should label each part and live rail, and drop the labels on request', () => {
    const labelled = renderBreadboardView(fixture('blinker555')).svg;
    expect(labelled.match(/class="bb-label"/gu)).toHaveLength(7);
    expect(labelled).toMatch(/class="bb-rail-label"[^>]*>VCC</u);
    const bare = renderBreadboardView(fixture('blinker555'), { labels: false }).svg;
    expect(bare).not.toContain('bb-label');
    expect(bare).not.toContain('bb-rail-label');
  });

  it("should print every breakout pin's full name, so no two pins read alike", () => {
    const { svg } = renderBreadboardView(fixture('jst-programmer'));
    const breakout = partSvg(svg, 'U1');
    const names = [...breakout.matchAll(/rotate\(-90[^"]*"[^>]*>([^<]+)<\/text>/gu)].map(([, name]) => name);
    expect(names).toHaveLength(57);
    expect(names).toEqual(expect.arrayContaining(['GPIO1', 'GPIO10', 'GPIO19']));
  });

  it('should describe itself, each part and each wire to assistive technology', () => {
    const { svg } = renderBreadboardView(fixture('led'));
    expect(rootTag(svg)).toMatch(/role="img" aria-label="Breadboard view: 2 parts and \d+ wires? on BB400"/u);
    expect(partSvg(svg, 'R1')).toMatch(/<title>R1 470Ω: pin 1 → [^,]+, pin 2 → [^<]+<\/title>/u);
    expect(svg).toMatch(/<g class="bb-wire"[^>]*><title>Wire, [^<]+ → [^<]+<\/title>/u);
  });

  it('should never draw a white or grey wire, which would vanish against the board', () => {
    for (const name of ['blinker555', 'mcu', 'jst-programmer']) {
      const colours = new Set(
        [...renderBreadboardView(fixture(name)).svg.matchAll(/data-color="(\w+)"/gu)].map(([, c]) => c),
      );
      expect([...colours].filter((colour) => colour === 'white' || colour === 'grey')).toEqual([]);
    }
  });

  it('should report that the wiring matches the netlist', () => {
    for (const name of ['led', 'blinker555', 'transistor', 'mcu', 'jst-programmer']) {
      const view = renderBreadboardView(fixture(name));
      expect(view.connected).toBe(true);
      expect(view.skipped).toEqual([]);
    }
  });
});
