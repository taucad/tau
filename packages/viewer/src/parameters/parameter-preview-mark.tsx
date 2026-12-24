import { CircleDashed, EqualApproximately } from 'lucide-react';
import { Badge } from '@taucad/ui/components/badge';

/**
 * What a view shows while a parameter is dragged, when it is not the kernel's build. `unconfirmed`: computed for the
 * dragged value, and not checked by a build yet. `approximate`: an estimate between two builds.
 * @public
 */
export type ParameterPreviewKind = 'unconfirmed' | 'approximate';

const marks = {
  unconfirmed: { icon: CircleDashed, label: 'Unconfirmed preview', detail: 'The model is not rebuilt yet.' },
  approximate: {
    icon: EqualApproximately,
    label: 'Approximate preview',
    detail: 'The shape is an estimate until the model is rebuilt.',
  },
} as const;

/**
 * Marks a view whose picture is a parameter preview and not the built model. It floats in the top corner of the nearest
 * positioned ancestor, so it moves nothing and takes no pointer. Keep it mounted while the view can show a preview: the
 * region is announced when the mark appears, once for a drag.
 *
 * @param props - The preview on screen, or `undefined` while the view shows the kernel's build.
 * @returns The status region, empty without a preview.
 * @public
 *
 * @example <caption>A drag's preview</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { ParameterPreviewMark } from '@taucad/viewer/parameters/parameter-preview-mark';
 *
 * export const mark = createElement(ParameterPreviewMark, { preview: 'unconfirmed' });
 * ```
 */
export function ParameterPreviewMark({
  preview,
}: {
  readonly preview: ParameterPreviewKind | undefined;
}): React.JSX.Element {
  const mark = preview === undefined ? undefined : marks[preview];
  return (
    /* On a phone the project's floating top bar covers the corner, so the mark sits under it. */
    <div
      role='status'
      data-slot='parameter-preview-mark'
      className='pointer-events-none absolute top-2 left-2 z-10 flex max-md:top-16'
    >
      {mark === undefined ? null : (
        /* The badge has no fill, so it stands on the surface the viewer's bar and status pill use. */
        <div className='flex rounded-md bg-sidebar shadow-xs'>
          <Badge variant='outline'>
            <mark.icon aria-hidden />
            {mark.label}
            <span className='sr-only'>. {mark.detail}</span>
          </Badge>
        </div>
      )}
    </div>
  );
}
