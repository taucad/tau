// @vitest-environment node
/**
 * The probe's Rules 1–3 on hand-built reports: a list row's 40px fill (Rule 11, OP25, OP40) and the push-reveal's
 * named page strip are the two shapes the sizes admit beyond 44, 36 and 24, and a disabled control is not sized. A
 * control behind an open modal layer or cut by the viewport takes no tap where it stands, so no rule holds it, and a
 * segment is sized by its track.
 */

import { describe, expect, it } from 'vitest';
import { ruleViolations } from '#support/mobile-probe.js';
import type { ProbeBox, ProbedControl, ProbeReport } from '#support/mobile-probe.js';

const box = (top: number, height: number, width = 200): ProbeBox => ({ left: 0, top, width, height });

const control = (overrides: Partial<ProbedControl> & Pick<ProbedControl, 'name' | 'drawn' | 'hit'>): ProbedControl => ({
  matches: [],
  edgesReach: [true, true, true, true],
  radius: '12px',
  cornerShape: 'round',
  fill: 'rgba(0, 0, 0, 0)',
  border: 'rgba(0, 0, 0, 0)',
  borderWidth: '0px',
  open: false,
  ring: '',
  disabled: false,
  listRow: false,
  scrim: false,
  background: false,
  clipped: false,
  excluded: false,
  ...overrides,
});

const report = (...controls: ProbedControl[]): ProbeReport => ({ viewport: { width: 390, height: 844 }, controls });

describe('ruleViolations', () => {
  it('should admit a list row that draws 40px and reaches the 44px pitch', () => {
    expect(
      ruleViolations(report(control({ name: 'Projects', drawn: box(100, 40), hit: box(98, 44), listRow: true }))),
    ).toEqual([]);
  });

  it('should hold a 40px button outside a list to 44, 36 or 24', () => {
    expect(ruleViolations(report(control({ name: 'Save', drawn: box(100, 40), hit: box(98, 44) })))).toEqual([
      'Rule 2 "Save": drawn 40px high',
    ]);
  });

  it('should hold a 40px list row whose target stops short of the pitch', () => {
    expect(
      ruleViolations(report(control({ name: 'Projects', drawn: box(100, 40), hit: box(100, 40), listRow: true }))),
    ).toEqual(['Rule 1 "Projects": hit box 200×40', 'Rule 2 "Projects": drawn 40px high']);
  });

  it('should not size a named scrim-type strip, but should size an unnamed one', () => {
    const strip = {
      name: 'Close sidebar',
      drawn: box(0, 844, 70),
      hit: box(0, 844, 70),
      edgesReach: [true, true, true, false],
    } as const;
    expect(ruleViolations(report(control({ ...strip, scrim: true })))).toEqual([]);
    expect(ruleViolations(report(control({ ...strip, name: 'button' })))).toEqual([
      'Rule 2 "button": drawn 844px high',
      'Rule 1 "button": a tap inside its drawn box reaches another control',
    ]);
  });

  it('should not size a disabled control, which takes no tap, but should still check its shape', () => {
    expect(
      ruleViolations(
        report(
          control({
            name: 'Search projects',
            drawn: box(100, 32, 472),
            hit: box(100, 32, 472),
            edgesReach: [false, false, false, false],
            radius: '16px',
            cornerShape: 'none',
            disabled: true,
          }),
        ),
      ),
    ).toEqual(['Rule 3 "Search projects": full radius without corner-shape: round']);
  });

  it('should hold a touch tablet control to the 24px target of WCAG 2.5.8, not the 44px phone target', () => {
    const tablet = (...controls: ProbedControl[]): ProbeReport => ({
      viewport: { width: 1024, height: 768 },
      controls,
    });
    const row = { name: 'Projects', drawn: box(100, 32), hit: box(99, 34) };
    expect(ruleViolations(tablet(control(row)), { sizes: false })).toEqual([]);
    expect(ruleViolations(report(control(row)), { sizes: false })).toEqual(['Rule 1 "Projects": hit box 200×34']);
    expect(
      ruleViolations(tablet(control({ name: 'More', drawn: box(100, 20, 20), hit: box(100, 20, 20) })), {
        sizes: false,
      }),
    ).toEqual(['Rule 1 "More": hit box 20×20']);
  });

  it('should hold the same control to Rules 1 and 2 once it is enabled', () => {
    expect(
      ruleViolations(report(control({ name: 'Search projects', drawn: box(100, 32, 472), hit: box(100, 32, 472) }))),
    ).toEqual(['Rule 1 "Search projects": hit box 472×32', 'Rule 2 "Search projects": drawn 32px high']);
  });

  it('should not hold a control behind an open modal layer, but should hold the same control in front of it', () => {
    const toggle = { name: 'Toggle Sidebar', drawn: box(4, 28, 28), hit: box(0, 40, 28) };
    expect(ruleViolations(report(control({ ...toggle, background: true })))).toEqual([]);
    expect(ruleViolations(report(control(toggle)))).toEqual([
      'Rule 1 "Toggle Sidebar": hit box 28×40',
      'Rule 2 "Toggle Sidebar": drawn 28px high',
    ]);
  });

  it('should not hold a control the viewport cuts, but should hold the same control inside it', () => {
    const remix = {
      name: 'Remix',
      drawn: box(621, 36, 112),
      hit: box(617, 40, 112),
      edgesReach: [true, false, false, false],
    } as const;
    expect(ruleViolations(report(control({ ...remix, clipped: true })))).toEqual([]);
    expect(ruleViolations(report(control(remix)))).toEqual([
      'Rule 1 "Remix": hit box 112×40',
      'Rule 1 "Remix": a tap inside its drawn box reaches another control',
    ]);
  });

  it('should size a segment by its 36px track, and a segment outside a track by itself', () => {
    const segment = { name: 'Replicad', drawn: box(143, 30, 130), hit: box(136, 44, 130) };
    expect(ruleViolations(report(control({ ...segment, trackHeight: 36 })))).toEqual([]);
    expect(ruleViolations(report(control(segment)))).toEqual(['Rule 2 "Replicad": drawn 30px high']);
  });
});
