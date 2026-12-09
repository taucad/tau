/**
 * The viewer's width tiers. A divider resizes the viewer lane at pointer rate, and in WebKit a query container makes
 * every such step restyle its whole subtree, so no box a divider resizes is a query container (editor layout
 * performance, R2 and I3). Instead the layout owner, which already knows the width, publishes the tier as the
 * `data-viewer-width` attribute, writing it only when a breakpoint is crossed, and the tier variants in
 * `@taucad/ui/styles/tokens.css` read it:
 *
 * | Variant          | Was                       | Tiers          |
 * | ---------------- | ------------------------- | -------------- |
 * | `viewer-max-sm:` | `@max-[20rem]/viewer:`    | `xs`           |
 * | `viewer-max-md:` | `@max-[420px]/viewer:`    | `xs`, `sm`     |
 * | `viewer-lg:`     | `@min-[520px]/viewer:`    | `lg`, `xl`     |
 * | `viewer-max-xl:` | `@max-xl/viewer:`         | below `xl`     |
 * | `viewer-xl:`     | `@xl/viewer:`             | `xl`           |
 *
 * The nearest publishing ancestor decides, as the nearest container did, for up to two nesting levels: a stage that
 * publishes its own width inside a lane that publishes the lane's width uses the stage's, as `ViewerStage` does while
 * it is the fullscreen element.
 */
/**
 * The widths, in CSS pixels, at which each tier above `xs` starts.
 *
 * @public
 */
export const viewerWidthBreakpoints = { sm: 320, md: 420, lg: 520, xl: 576 } as const;

/**
 * The viewer's width class: `xs` below 320 px, then `sm`, `md`, `lg` and `xl` from each of
 * {@link viewerWidthBreakpoints}.
 *
 * @public
 */
export type ViewerWidthTier = 'xs' | keyof typeof viewerWidthBreakpoints;

/**
 * The tier of a viewer this wide.
 *
 * @param width - The viewer's content width in CSS pixels.
 * @returns The tier the width falls in.
 * @public
 */
export function viewerWidthTier(width: number): ViewerWidthTier {
  if (width >= viewerWidthBreakpoints.xl) {
    return 'xl';
  }
  if (width >= viewerWidthBreakpoints.lg) {
    return 'lg';
  }
  if (width >= viewerWidthBreakpoints.md) {
    return 'md';
  }
  return width >= viewerWidthBreakpoints.sm ? 'sm' : 'xs';
}

/**
 * Publishes a viewer's tier on the element the tier variants read (`data-viewer-width`). It writes only when the tier
 * changes, so a resize restyles the viewer once per breakpoint crossed and not once per pixel.
 *
 * @param element - The publishing element: the viewer's lane or stage box.
 * @param width - Its content width in CSS pixels, from the layout owner's own numbers.
 * @public
 */
export function publishViewerWidth(element: Pick<HTMLElement, 'dataset'>, width: number): void {
  const tier = viewerWidthTier(width);
  if (element.dataset['viewerWidth'] !== tier) {
    element.dataset['viewerWidth'] = tier;
  }
}

/**
 * Publishes the tier of a viewer box that no divider resizes, such as a page-wide viewer, from a ResizeObserver's
 * entries. It is a ref callback: pass it as the box's `ref`, and React disconnects the observer when the box goes. A
 * box a divider resizes takes its width from the divider's owner through {@link publishViewerWidth} instead.
 *
 * @param element - The publishing element (`null` only from React's typing; it never passes one to a ref callback
 *   that returns a cleanup).
 * @returns The cleanup that stops observing it.
 * @public
 */
// oxlint-disable-next-line no-restricted-types -- React's ref callback type admits null.
export function observeViewerWidth(element: HTMLElement | null): (() => void) | undefined {
  if (element === null) {
    return undefined;
  }
  const observer = new ResizeObserver(([entry]) => {
    if (entry) {
      publishViewerWidth(element, entry.contentRect.width);
    }
  });
  observer.observe(element);
  return () => {
    observer.disconnect();
  };
}
