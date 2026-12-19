import { describe, expect, it, vi } from 'vitest';
import { viewerRenderProfile } from '@taucad/types/constants/viewer-render-profile';
import { GroundSelfShadowBaker, GroundSelfShadowLight } from '#graphics/three/ground/ground-self-shadow.js';

const { selfShadow } = viewerRenderProfile.ground;

describe('GroundSelfShadowBaker', () => {
  it('should lay one tile per light sample out in a square-ish atlas and release it on dispose', () => {
    const baker = new GroundSelfShadowBaker('coarse');
    const released = vi.fn();
    baker.target.addEventListener('dispose', released);
    const columns = Math.ceil(Math.sqrt(selfShadow.samples));
    const rows = Math.ceil(selfShadow.samples / columns);

    expect(baker.target.width).toBe(columns * selfShadow.tile.coarse);
    expect(baker.target.height).toBe(rows * selfShadow.tile.coarse);
    expect(baker.atlas.shears).toHaveLength(selfShadow.samples);
    expect(baker.taps).toBe(1);
    baker.dispose();

    expect(released).toHaveBeenCalledOnce();
  });

  it('should filter the penumbra on the full tier only', () => {
    const full = new GroundSelfShadowBaker('full');
    expect(full.taps).toBe(5);
    full.dispose();
  });
});

describe('GroundSelfShadowLight', () => {
  it("should apply the colour scheme's strengths while active and nothing otherwise", () => {
    const baker = new GroundSelfShadowBaker('coarse');
    const light = new GroundSelfShadowLight(baker);

    expect([light.indirect.value, light.direct.value]).toStrictEqual([0, 0]);
    light.setActive(true, 'dark');
    expect([light.indirect.value, light.direct.value]).toStrictEqual([
      selfShadow.strength.dark.indirect,
      selfShadow.strength.dark.direct,
    ]);
    light.setActive(false, 'dark');
    expect([light.indirect.value, light.direct.value]).toStrictEqual([0, 0]);
    baker.dispose();
  });
});
