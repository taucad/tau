import { useCallback, useSyncExternalStore } from 'react';
import { Topic } from '@taucad/events';

/** A file pane's other view (a Markdown file's source or preview), as the phone Editor's ⋯ offers it. */
export type FilePaneAlternateView = Readonly<{
  /** The menu item's label: "View source", "View preview". */
  label: string;
  /** Shows that view in the pane. */
  select: () => void;
}>;

const views = new Map<string, FilePaneAlternateView>();
const changes = new Topic<void>({ name: 'FilePaneAlternateView.changes' });

const notify = (): void => {
  changes.emit();
};

/**
 * Offer a hosted file pane's other view to the header that hosts it. A phone Editor's drawer bar holds only Close, the
 * title pill and ⋯ (Mobile UI Policy, Rule 6a), so the pane hands the switch to ⋯ instead of drawing it in the bar.
 *
 * @param panelId - The pane's Dockview panel id.
 * @param view - Its other view.
 * @returns Withdraws the offer.
 */
// oxlint-disable-next-line tau-lint/branded-id-signature -- a Dockview panel id, which has no id kind; it only keys this in-memory store.
export function offerFilePaneAlternateView(panelId: string, view: FilePaneAlternateView): () => void {
  views.set(panelId, view);
  notify();
  return () => {
    if (views.get(panelId) === view) {
      views.delete(panelId);
      notify();
    }
  };
}

const subscribe = (listener: () => void): (() => void) => changes.subscribe(listener);

/**
 * The other view a hosted file pane offers, if any.
 *
 * @param panelId - The pane's Dockview panel id.
 * @returns Its other view, or `undefined`.
 */
// oxlint-disable-next-line tau-lint/branded-id-signature -- a Dockview panel id, which has no id kind; it only keys this in-memory store.
export function useFilePaneAlternateView(panelId: string): FilePaneAlternateView | undefined {
  const read = useCallback(() => views.get(panelId), [panelId]);
  return useSyncExternalStore(subscribe, read, read);
}
