import { describe, expect, it } from 'vitest';
import { opensInViewer, shouldShowOpenRenderButton } from '#components/files/open-render-button.ignore.js';

describe('shouldShowOpenRenderButton', () => {
  it('returns false for GeoSpec test entry paths', () => {
    expect(shouldShowOpenRenderButton('mainWing.geospec.ts')).toBe(false);
    expect(shouldShowOpenRenderButton('tests/smoke/main.geospec.ts')).toBe(false);
  });

  it('returns true for CAD entry paths', () => {
    expect(shouldShowOpenRenderButton('parts/fuselage.ts')).toBe(true);
    expect(shouldShowOpenRenderButton('main.scad')).toBe(true);
  });
});

describe('opensInViewer', () => {
  const capabilities = {
    registrations: [
      { kind: 'kernel', extensions: ['step', 'stp'] },
      { kind: 'kernel', extensions: ['stl', '3mf'] },
      { kind: 'kernel', extensions: ['ts'] },
      { kind: 'transcoder' },
    ],
  };

  it('should open a file whose extension a registered kernel claims, in any case', () => {
    expect(opensInViewer('.tau/artifacts/call_1__main.ts-stl/main.stl', capabilities)).toBe(true);
    expect(opensInViewer('parts/Bracket.STEP', capabilities)).toBe(true);
  });

  it('should not open a file no kernel claims, a GeoSpec test, or anything before the runtime reports', () => {
    expect(opensInViewer('docs/drawing.pdf', capabilities)).toBe(false);
    expect(opensInViewer('main.geospec.ts', capabilities)).toBe(false);
    expect(opensInViewer('part.stl', undefined)).toBe(false);
  });
});
