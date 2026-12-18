import { describe, expect, it } from 'vitest';
import { createFieldProgram } from '#index.js';
import { thinShellEar, thinShellEarField } from '#testing.js';

describe('the thin-shell ear fixture', () => {
  it('should be a valid field program', () => {
    expect(createFieldProgram(thinShellEar).module.code).toContain('fn m_field');
  });

  it('should be solid in its wall and empty in its scoop and outside', () => {
    expect(thinShellEarField([0, 2.3, 0])).toBeLessThan(0);
    expect(thinShellEarField([0, -1.7, 6])).toBeGreaterThan(0);
    expect(thinShellEarField([0, 0, 20])).toBeGreaterThan(0);
  });
});
