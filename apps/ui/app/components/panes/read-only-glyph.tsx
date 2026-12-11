import { Lock } from 'lucide-react';
import { cn } from '@taucad/ui/utils/cn';

/**
 * The lock that marks a file the person cannot change, wherever the Editor or the Files tree names it: the
 * breadcrumbs, the file tree's read-only roots, the phone Editor's title pill and its Open files rows. Decorative: the
 * text beside it says why the file is read-only.
 *
 * @param properties - Its size and colour, when the place it sits in does not set them.
 * @returns The glyph.
 */
export function ReadOnlyGlyph({ className }: { readonly className?: string }): React.JSX.Element {
  return <Lock aria-hidden data-provenance-glyph='lock' className={cn('shrink-0', className)} />;
}
