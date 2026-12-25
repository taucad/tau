import { describe, expect, it } from 'vitest';
import { defaultMachineProfileId, machineProfileIdSchema } from '#machine-profile-id.js';

describe('machine profile ids', () => {
  it.each(['default', 'fast-draft-2', 'a', 'a'.repeat(64)])('should accept %s', (id) => {
    expect(machineProfileIdSchema.parse(id)).toBe(id);
  });

  it.each(['', 'Fast', 'fast--draft', '-fast', 'fast-', 'fast draft', 'a'.repeat(65)])('should refuse %j', (id) => {
    expect(machineProfileIdSchema.safeParse(id).success).toBe(false);
  });

  it('should name the default profile as the settings file always has', () => {
    expect(defaultMachineProfileId).toBe('default');
  });
});
