import { Color, LinearSRGBColorSpace } from 'three';
import type { Scene, ToneMapping } from 'three';
import type { Node, TextureNode } from 'three/webgpu';
import { float, renderOutput, sRGBTransferEOTF, select, uniform, vec4 } from 'three/tsl';
import { createBackdropNode } from '#graphics/three/ground/backdrop.js';
import { aoTexel } from '#graphics/three/ao-normal.js';

const noBackground = new Color(0, 0, 0);

/**
 * Show the page colour the scene is drawn over as the page paints it.
 *
 * The viewer gives its scene an opaque `scene.background` in the page's colour (`react/transmission-backdrop.tsx`),
 * so transmission has an opaque source of light behind it. The frame is tone-mapped as a whole, which would show
 * that background darker than the page (Neutral maps white to about `#F0F0F0` and crushes `#171717` to black).
 * Where the scene pass kept its clear depth, this restores the page colour exactly and keeps only what tone mapping
 * made of anything drawn there without depth (a ghosted surface), as an offset from the page. Where the viewer
 * publishes a backdrop (the scheme's vertical gradient, `ground/backdrop.ts`), the backdrop is shown there instead of
 * the flat page colour.
 *
 * @param options - The scene whose background is shown, the scene pass depth, its depth convention and tone mapping.
 * @returns A function of the uv and the tone-mapped linear colour there, giving the colour to show.
 * @internal
 */
export const createPageBackground = ({
  scene,
  depth,
  reversedDepth,
  toneMapping,
}: {
  readonly scene: Scene;
  readonly depth: TextureNode;
  readonly reversedDepth: boolean;
  readonly toneMapping: ToneMapping;
}): ((uv: Node<'vec2'>, toneMapped: Node<'vec4'>) => Node<'vec4'>) => {
  /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- TSL fluent builder is typed loosely in @types/three. */
  const page = uniform(new Color()).onRenderUpdate(() =>
    scene.background instanceof Color ? scene.background : noBackground,
  );
  const hasPage = uniform(0).onRenderUpdate(() => (scene.background instanceof Color ? 1 : 0));
  const clearDepth = float(reversedDepth ? 0 : 1);
  const pageToneMapped = renderOutput(vec4(page, 1), toneMapping, LinearSRGBColorSpace).rgb;
  const backdrop = createBackdropNode(scene);
  return (uv, toneMapped) => {
    const sceneDepth = depth.load(aoTexel(depth, uv)).r;
    const isPage = hasPage.greaterThan(0).and(sceneDepth.equal(clearDepth));
    const gradient = sRGBTransferEOTF(backdrop.color(uv)) as Node<'vec3'>;
    const shown = select<'vec3'>(backdrop.active.greaterThan(0), gradient, page as unknown as Node<'vec3'>);
    return select<'vec4'>(isPage, vec4(toneMapped.rgb.sub(pageToneMapped).add(shown), toneMapped.a), toneMapped);
  };
  /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
};
