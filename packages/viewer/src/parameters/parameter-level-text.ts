import type { ParameterLevel } from '#parameters/rjsf-context.js';

/** Why the view can, or cannot, follow a parameter, for someone who draws parts and does not know the kernel. */
const reasonText: Readonly<Record<string, string>> = {
  'transform-only': 'It only moves parts, so the view can move them as you drag. The model is rebuilt when you let go.',
  lifted: 'Tau knows how the faces follow this value, so the view can too. The model is rebuilt when you let go.',
  'no-rule': 'The model uses it in a step that Tau cannot preview yet.',
  anchors: 'Tau can only estimate the shape between two rebuilds.',
  count: 'It sets how many of something there are, so faces can appear or disappear.',
  equality: 'The model checks it for an exact value, so a change can switch to a different shape.',
  rounding: 'The model rounds it, so the shape changes in steps.',
  toggle: 'It switches between shapes, so faces can appear or disappear.',
  text: 'It is text, which has no values in between to preview.',
  escape: 'The model uses it in code that Tau cannot follow.',
  'geometry-read': 'The model measures the finished shape to use it, so the shape has to be built first.',
  'unstable-structure': 'A small change can add or remove faces.',
  'program-too-large': 'The model has too much detail to preview without a rebuild.',
  'trace-diverged': 'The quick preview did not match the built model, so Tau does not use it.',
  'check-failed': 'The quick preview did not pass its check against the built model, so Tau does not use it.',
  'unused-at-base': 'Nothing in the model uses it at the current values. A rebuild finds out if that changes.',
  'opted-out': 'The model asks for a rebuild on every change.',
  'no-trace': 'Tau has no quick preview for this model.',
  'no-guard': 'Tau cannot tell when faces would meet or disappear, so it rebuilds to be safe.',
  'at-base': 'Tau knows how the faces start to move, but not how far that holds, so it rebuilds to be safe.',
  'parity-unavailable': 'Tau could not check a quick preview of this model, so it does not use one.',
};

/**
 * A parameter's level in words, true of a drag that starts now.
 *
 * @param level - The level and its reason code, and what stands in its way for now.
 * @returns A title for what a drag does, and why; never the code. `isPreviewable` tells which glyph stands for it: a
 *   preview that is only on its way keeps its own, so a glyph does not change with each build.
 */
export const describeParameterLevel = ({
  level,
  reason,
  blocked,
}: ParameterLevel): Readonly<{ isPreviewable: boolean; title: string; why: string }> => {
  const isPreviewable = level === 'pose' || level === 'exact';
  if (isPreviewable && blocked === 'no-program') {
    return {
      isPreviewable,
      title: 'No quick preview right now',
      why: 'A drag rebuilds the model until there is one again.',
    };
  }
  if (isPreviewable && blocked === 'failed-build') {
    return {
      isPreviewable,
      title: 'No quick preview right now',
      why: 'The last build failed, so the view follows a drag again once the model builds.',
    };
  }
  if (isPreviewable && blocked === 'other-view') {
    return {
      isPreviewable: false,
      title: 'Rebuilds the model',
      why: 'Another open view of this model cannot follow a drag without a rebuild.',
    };
  }
  return {
    isPreviewable,
    title: isPreviewable ? 'Updates instantly while dragging' : 'Rebuilds the model',
    why:
      reasonText[reason] ??
      (isPreviewable ? 'The model is rebuilt when you let go.' : 'Tau cannot preview it without a rebuild.'),
  };
};
