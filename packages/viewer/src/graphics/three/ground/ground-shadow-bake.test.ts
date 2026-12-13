import { describe, expect, it, vi } from 'vitest';
import { GroundShadowBaker } from '#graphics/three/ground/ground-shadow-bake.js';

describe('GroundShadowBaker', () => {
  it('should release its area targets on dispose', () => {
    const baker = new GroundShadowBaker();
    const released = vi.fn();
    const { area, contact } = baker.targets;
    area.addEventListener('dispose', released);

    expect(contact).toBeUndefined();
    baker.dispose();

    expect(released).toHaveBeenCalledOnce();
  });
});
