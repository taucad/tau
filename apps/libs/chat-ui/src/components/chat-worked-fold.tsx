import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { Button } from '@taucad/ui/components/button';
import { cn } from '@taucad/ui/utils/cn';
import { chatBlockStackClassName } from '#components/chat-block-stack.js';
import { ChatActivityLineContent, ChatRow, activityLineClassName } from '#components/chat-activity-group.js';

type ChatWorkedFoldProps = {
  /** Every tool family the narrative ran, as an activity summary reads it ("Read files, ran commands"). */
  readonly summary: string;
  /** The working narrative: commentary and activity lines, in order. */
  readonly children: React.ReactNode;
  /** How long the turn worked, formatted ("5m 32s"); absent when its run has not recorded an end. */
  readonly elapsed?: string;
  /** Held at the line's far edge, as on every activity line: the narrative's latest images. */
  readonly trailing?: React.ReactNode;
};

/**
 * A finished turn's working narrative, folded to one line with the time the turn worked and what it did.
 *
 * The line rests closed and only the reader opens it, like every transcript disclosure. Opened, the narrative reads
 * as it did live, in the same 8 px stack as the answer, under a hairline that marks where it ends and the answer
 * begins.
 *
 * @param properties - The fold's summary, the time worked, its image preview and the narrative it holds.
 * @returns The fold's line and, once opened, the narrative.
 */
export function ChatWorkedFold({ summary, children, elapsed, trailing }: ChatWorkedFoldProps): React.JSX.Element {
  const detail = summary === '' ? '' : `${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;
  return (
    /* A width container, like an activity group, so the preview shows fewer images in a narrow pane. */
    <Collapsible data-slot='worked-fold' className='@container/activity-line'>
      <ChatRow>
        <CollapsibleTrigger asChild>
          {/* Text-first like every settled activity line: the leading slot belongs to the live line alone. */}
          <Button variant='ghost' size='xs' className={activityLineClassName}>
            {/* One truncating label, the anatomy every activity line shares, so nothing in the line can overflow into
             * its previews: a narrow line cuts its words from the end, the summary first and the time last. */}
            <ChatActivityLineContent
              label={`${elapsed === undefined ? 'Worked' : `Worked for ${elapsed}`}${detail === '' ? '' : ` · ${detail}`}`}
              trailing={trailing}
            />
          </Button>
        </CollapsibleTrigger>
      </ChatRow>
      <CollapsibleContent>
        <div
          role='region'
          aria-label='Working narrative'
          data-slot='chat-block-stack'
          /* 8 px below the line, the stack's gap, as an opened line's rows stand (`activityContainerClassName`). */
          className={cn(chatBlockStackClassName, 'mt-2 ml-1.5 border-l pl-3')}
        >
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
