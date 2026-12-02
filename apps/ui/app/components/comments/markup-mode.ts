import type { ReactNode } from 'react';
import type { ImageCarouselMarkup } from '#components/ui/image-carousel-dialog.js';

/**
 * The image viewer's mark up mode, for `ImageCarouselDialog`'s `markup`: the viewer turns into the mark up surface in
 * place, with its tools in a bar at the bottom. Kept apart from the surface, which loads only when mark up opens.
 *
 * @param content - The mark up surface.
 * @returns The viewer's mark up mode.
 */
export const imageMarkupMode = (content: ReactNode): ImageCarouselMarkup => ({
  content,
  title: 'Mark up image',
  description: 'Pin comments on the image and draw on it. The marks are sent with your next message.',
});
