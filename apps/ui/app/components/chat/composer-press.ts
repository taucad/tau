/** What keeps a press for itself: a control, a link, or something else the person can type in. */
const interactiveSelector =
  'button, a[href], input, textarea, select, label, summary, [role=button], [role=option], [role=menuitem], [contenteditable]';

/** Whether the press is on the element's own scrollbar, outside its content box; the browser scrolls with it. */
const isOnScrollbar = (target: Element, { offsetX, offsetY }: MouseEvent): boolean =>
  (target.scrollHeight > target.clientHeight && offsetX >= target.clientWidth) ||
  (target.scrollWidth > target.clientWidth && offsetY >= target.clientHeight);

/**
 * The composer box's one press rule, for the rich composer and the native inputs served before it: a primary press
 * anywhere inside the box's border that is not on a control goes to its text. It belongs on the box itself, so padding,
 * gaps between controls and whatever the box holds next are covered without a handler of their own.
 *
 * It acts on the press, not the click, and prevents its default: the text never loses focus to the box and gets it
 * back, and a selection dragged out of the text and released over the padding stays selected.
 *
 * @param event - The box's `mousedown`.
 * @param focusText - Focuses the box's text.
 */
export const focusTextOnPress = (event: React.MouseEvent<HTMLElement>, focusText: () => void): void => {
  const { target, currentTarget: box } = event;
  if (
    event.button !== 0 ||
    event.defaultPrevented ||
    !(target instanceof Element) ||
    /* A menu or dialog portalled out of the box still bubbles here through React. */
    !box.contains(target) ||
    isOnScrollbar(target, event.nativeEvent)
  ) {
    return;
  }
  const control = target.closest(interactiveSelector);
  if (control !== null && box.contains(control)) {
    return;
  }
  event.preventDefault();
  focusText();
};
