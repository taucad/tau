import { cn } from '@taucad/ui/utils/cn';

/* One period of the divider's wave, as a mask over the rule's background colour. */
const waveMask = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='4' viewBox='0 0 10 4'><path d='M0 2 Q2.5 0.25 5 2 T10 2' fill='none' stroke='black' stroke-width='1'/></svg>",
)}")`;
const waveStyle: React.CSSProperties = {
  maskImage: waveMask,
  maskRepeat: 'repeat-x',
  maskPosition: 'center',
  maskSize: '10px 4px',
};

type ChatTranscriptDividerProperties = Readonly<{
  /** The divider's words: a day and time, or `New`. */
  label: string;
  /** `time` marks when the messages below were written; `new` marks the first message the reader has not seen. */
  tone: 'time' | 'new';
  className?: string;
}>;

/**
 * A transcript divider: centred words between two wavy rules. A `time` divider dates what follows (the top of the
 * thread, and after a long pause); a `new` divider, its wave in the accent, marks where the messages that arrived while the reader
 * was away begin.
 *
 * @param properties - The words, the tone and placement classes.
 * @returns The divider, a separator for assistive technology named by its words.
 */
export function ChatTranscriptDivider({ label, tone, className }: ChatTranscriptDividerProperties): React.JSX.Element {
  // The words stay muted in both tones; only a `new` divider's wave takes the accent.
  const rule = cn(
    'h-1 min-w-0 flex-1',
    tone === 'time' ? 'bg-muted-foreground/30' : 'bg-primary/60 dark:bg-primary/85',
  );
  return (
    <div
      role='separator'
      aria-label={label}
      data-slot='transcript-divider'
      data-tone={tone}
      className={cn('flex items-center gap-3 py-2 text-sm text-muted-foreground select-none', className)}
    >
      <span aria-hidden='true' className={rule} style={waveStyle} />
      <span aria-hidden='true' className='shrink-0 tabular-nums'>
        {label}
      </span>
      <span aria-hidden='true' className={rule} style={waveStyle} />
    </div>
  );
}
