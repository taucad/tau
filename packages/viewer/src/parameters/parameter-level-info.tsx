import { useCallback, useSyncExternalStore } from 'react';
import { Hammer, Zap } from 'lucide-react';
import { cn } from '@taucad/ui/utils/cn';
import { ParameterInfo } from '#parameters/parameter-group-card.jsx';
import { describeParameterLevel } from '#parameters/parameter-level-text.js';
import type { ParameterLevelSource } from '#parameters/rjsf-context.js';

/**
 * A parameter's level as a glyph at the end of its name column: whether the view follows a drag at once or the model is
 * rebuilt, and why in its tooltip (on a phone, its page). A row that rebuilds is marked at rest; one that follows at
 * once is as expected, so its glyph waits for the row's hover or focus. The two glyphs differ in shape and in name. While
 * a new build has no preview yet, only the words change.
 *
 * @param props - The levels, the row's JSON pointer and its name.
 * @returns The glyph, or nothing while the parameter has no level.
 */
export function ParameterLevelInfo({
  source,
  pointer,
  name,
}: {
  readonly source: ParameterLevelSource;
  readonly pointer: string;
  readonly name: string;
}): React.ReactNode {
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source]);
  const level = useSyncExternalStore(
    subscribe,
    () => source.level(pointer),
    () => undefined,
  );
  if (level === undefined) {
    return null;
  }
  const { isPreviewable, title, why } = describeParameterLevel(level);
  return (
    /* The column's end, so the glyphs line up. On a phone the padding keeps its 44px target off the reset button's. A
     * hidden glyph keeps its place, so nothing moves on hover. */
    <span
      className={cn(
        'ml-auto flex shrink-0 md:-mr-1 max-md:pointer-coarse:pl-2.5',
        isPreviewable &&
          'opacity-0 group-focus-within/field:opacity-100 group-hover/field:opacity-100 pointer-coarse:opacity-100',
      )}
    >
      <ParameterInfo
        label={`${name}: ${title.toLowerCase()}`}
        title={title}
        icon={isPreviewable ? Zap : Hammer}
        isStatus
      >
        {why}
      </ParameterInfo>
    </span>
  );
}
