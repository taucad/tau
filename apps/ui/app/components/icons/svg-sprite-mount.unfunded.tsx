import { useEffect } from 'react';
import spriteUrl from '@taucad/ui-kit/icons/generated/sprite.svg?url';
import { loadSvgSprite, SvgSpriteLoader, svgSpriteElementId } from '@taucad/ui-kit/icons/svg-sprite-loader';

const spriteUrls = [spriteUrl];

/**
 * Mounts the self-host icon set without cloud payment artwork.
 *
 * The server-rendered document loads the sprite with the loader's inline script. A client re-render of the document,
 * after a hydration failure, discards the element that script appended and never runs the script again, so the mount
 * calls the same loader, which appends the sprite when its element is missing (app styling performance B2).
 */
export function SvgSpriteMount(): React.JSX.Element {
  useEffect(() => {
    void loadSvgSprite(svgSpriteElementId, spriteUrls);
  }, []);

  return <SvgSpriteLoader urls={spriteUrls} />;
}
