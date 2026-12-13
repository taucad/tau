import { Color, LinearSRGBColorSpace } from 'three';
import type { Scene, ToneMapping } from 'three';
import type { Node, TextureNode } from 'three/webgpu';
import { float, renderOutput, sRGBTransferEOTF, screenUV, select, uniform, vec4 } from 'three/tsl';
import { createBackdropNode } from '#graphics/three/ground/backdrop.js';
import { aoTexel } from '#graphics/three/ao-normal.js';

const noBackground = new Color(0, 0, 0);

/**
 * Show the page colour the scene is drawn over as the page paints it.
 *
 * The viewer gives its scene an opaque `scene.background` in the page's colour (`react/transmission-backdrop.tsx`),
 * so transmission has an opaque source of light behind it. The frame is tone-mapped as a whole, which would show
 * that background darker than the page (Neutral maps white to about `#F0F0F0` and crushes `#171717` to black).
 * The scene pass draws the published backdrop (the scheme's vertical gradient, `ground/backdrop.ts`) or the flat page
 * colour behind the model ({@link createSceneBackgroundNode}). Where it kept its clear depth, this restores that colour
 * exactly and keeps only what tone mapping made of anything drawn there without depth (a ghosted surface), as an
 * offset from it.
 *
 * @param options - The scene whose background is shown, the scene pass depth, its depth convention and tone mapping.
 * @returns A function of the uv and the tone-mapped linear colour there, giving the colour to show.
 * @internal
 */
/**
 * The scene's own background in the linear working space at a screen uv (`0,0` top left): the published backdrop
 * where there is one, otherwise the page colour. The scene pass draws it behind the model, so transmission refracts
 * what the page shows, and {@link createPageBackground} recognises it to restore the page exactly.
 *
 * @param scene - The root scene.
 * @returns The colour at a uv, and whether the scene has a page background at all.
 */
const sceneBackdrop = (scene: Scene): { hasPage: Node<'float'>; linearAt: (uv: Node<'vec2'>) => Node<'vec3'> } => {
  /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- TSL fluent builder is typed loosely in @types/three. */
  const page = uniform(new Color()).onRenderUpdate(() =>
    scene.background instanceof Color ? scene.background : noBackground,
  );
  const hasPage = uniform(0).onRenderUpdate(() => (scene.background instanceof Color ? 1 : 0));
  const backdrop = createBackdropNode(scene);
  const linearAt = (uv: Node<'vec2'>): Node<'vec3'> =>
    select<'vec3'>(
      backdrop.active.greaterThan(0),
      sRGBTransferEOTF(backdrop.color(uv)) as Node<'vec3'>,
      page as unknown as Node<'vec3'>,
    );
  return { hasPage, linearAt };
  /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
};

/**
 * The scene pass's background node: the backdrop (or page colour) at each pixel, for `scene.backgroundNode` while the
 * scene pass draws. A flat `scene.background` alone would give glass only the page colour to refract, never the
 * gradient behind it.
 *
 * @param scene - The root scene.
 * @returns The node.
 * @internal
 */
export const createSceneBackgroundNode = (scene: Scene): Node<'vec3'> => sceneBackdrop(scene).linearAt(screenUV);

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
  const { hasPage, linearAt } = sceneBackdrop(scene);
  const clearDepth = float(reversedDepth ? 0 : 1);
  return (uv, toneMapped) => {
    const sceneDepth = depth.load(aoTexel(depth, uv)).r;
    const isPage = hasPage.greaterThan(0).and(sceneDepth.equal(clearDepth));
    // The scene pass drew this same colour here (createSceneBackgroundNode); tone mapping made `drawn` of it.
    const shown = linearAt(uv);
    const drawn = renderOutput(vec4(shown, 1), toneMapping, LinearSRGBColorSpace).rgb;
    return select<'vec4'>(isPage, vec4(toneMapped.rgb.sub(drawn).add(shown), toneMapped.a), toneMapped);
  };
  /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
};
