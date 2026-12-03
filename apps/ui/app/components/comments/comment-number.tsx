import { cn } from '@taucad/ui/utils/cn';

/**
 * A comment's number, as the chat and a comment's card show it: the mark its pin carries in the viewer, at rest. The
 * mark-up ink is a tint here (a quiet fill, a hairline and a numeral in the ink's text tone), because a row of solid
 * ink discs outweighs the words beside them. The pin heads keep the solid, cased ink that reads on any model.
 *
 * @param props - The number, and classes for its place in a row.
 * @returns The badge.
 */
export function CommentNumber({
  number,
  className,
}: {
  readonly number: number;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-full border border-markup-badge-foreground/30 bg-markup-badge text-xs font-semibold text-markup-badge-foreground tabular-nums',
        className,
      )}
    >
      {number}
    </span>
  );
}
