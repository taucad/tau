import { Camera } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardBody,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { cn } from '@taucad/ui/utils/cn';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useProject } from '#hooks/use-project.js';
import { viewName } from '#workbench-records/view-titles.js';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatMessageMedia, ChatMessageMediaThumbnails } from '#routes/w.$workspace.$project/chat-message-media.js';
import type { ChatMedia } from '#routes/w.$workspace.$project/chat-message-media.js';

function FilenameLink({ targetFile }: { readonly targetFile: string }): React.JSX.Element {
  return <ViewerLink path={targetFile}>{targetFile}</ViewerLink>;
}

type ScreenshotPart = AdmittedToolPart<typeof toolName.screenshot>;
type ScreenshotOutput = Extract<ScreenshotPart, { state: 'output-available' }>['output'];
type ScreenshotImage = ScreenshotOutput['images'][number];

/** The captures the transcript can draw: inline `data:` images and the chat's own attachments. */
const renderableScreenshots = (output: ScreenshotOutput): ScreenshotImage[] =>
  output.images.filter((image) =>
    'dataUrl' in image ? image.dataUrl.startsWith('data:') : image.path.startsWith('attachments/'),
  );

/**
 * What one image shows, as its caption: a 3D view's camera angle, a drawing's sheet, else the kernel view.
 *
 * @param image - The captured image.
 * @returns For example `isometric`, `A1` or `section`.
 */
export const screenshotCaption = (image: Pick<ScreenshotImage, 'view' | 'instance' | 'angle'>): string =>
  image.angle ?? image.instance ?? image.view;

/**
 * An image as media. A stored capture is named by what it shows, so when its bytes are not on this device the file
 * that stands in for it reads `isometric.png`, never the attachment's hash.
 */
const screenshotImageMedia = (image: ScreenshotImage): ChatMedia =>
  'dataUrl' in image
    ? { url: image.dataUrl, mediaType: image.dataUrl.slice(5, image.dataUrl.indexOf(';')) }
    : {
        url: image.path,
        mediaType: image.mimeType,
        filename: `${screenshotCaption(image)}.${image.mimeType === 'image/webp' ? 'webp' : 'png'}`,
      };

/**
 * The images a finished capture drew, in capture order: what its activity line previews.
 *
 * @param output - The capture's admitted output.
 * @returns Its drawable images as media.
 */
export const screenshotMedia = (output: ScreenshotOutput): readonly ChatMedia[] =>
  renderableScreenshots(output).map((image) => screenshotImageMedia(image));

/**
 * What a settled capture took, as its header names it, before the file it was taken of.
 *
 * @param images - The images the capture returned.
 * @returns For example `6 views`, `isometric view` or `sheet A1`.
 */
export const capturedSubject = (
  images: ReadonlyArray<Pick<ScreenshotImage, 'view' | 'instance' | 'angle'>>,
): string => {
  const [image] = images;
  if (images.length !== 1 || image === undefined) {
    return countOf(images.length, 'view');
  }
  if (image.angle !== undefined) {
    return `${image.angle} view`;
  }
  return image.instance === undefined ? `${image.view} view` : `sheet ${image.instance}`;
};

/** The saved workbench view a capture named, by the name the workbench shows for it. */
const useSavedViewName = (viewId: string | undefined): string | undefined => {
  const project = useProject({ enableNoContext: true });
  if (viewId === undefined) {
    return undefined;
  }
  const record = project?.viewRecords.get(viewId);
  return record === undefined ? 'a saved view' : viewName(record);
};

function CaptureHeader({
  verb,
  subject,
  targetFile,
  savedView,
  trailing,
}: {
  readonly verb: string;
  readonly subject: string | undefined;
  readonly targetFile: string | undefined;
  readonly savedView: string | undefined;
  readonly trailing?: ReactNode;
}): React.JSX.Element {
  const hasFile = targetFile !== undefined && targetFile !== '';
  const ellipsis = verb === 'Capturing' ? '…' : '';
  const subjectOf = subject === undefined ? '' : `${subject} of `;
  const targetText =
    savedView === undefined
      ? hasFile
        ? `${subjectOf}${targetFile}${ellipsis}`
        : `${subject ?? 'model'}${ellipsis}`
      : `${savedView}${ellipsis}`;
  return (
    <ChatToolCardHeader {...(trailing === undefined ? {} : { trailing })}>
      <ChatToolCardIcon icon={Camera} />
      <ChatToolCardTitle>
        <ChatToolHeadline
          verb={verb}
          target={
            savedView === undefined && hasFile ? (
              <>
                {subjectOf}
                <FilenameLink targetFile={targetFile} />
                {ellipsis}
              </>
            ) : (
              targetText
            )
          }
          targetText={targetText}
        />
      </ChatToolCardTitle>
    </ChatToolCardHeader>
  );
}

function CaptureImages({
  images,
  media,
}: {
  readonly images: readonly ScreenshotImage[];
  readonly media: readonly ChatMedia[];
}): React.JSX.Element {
  const isSingle = images.length === 1;
  return (
    <div className={cn('grid gap-2', isSingle ? 'grid-cols-1' : 'grid-cols-2 @md:grid-cols-3')}>
      {images.map((image, index) => {
        const caption = screenshotCaption(image);
        return (
          <figure
            key={JSON.stringify([image.view, image.instance, image.angle])}
            className={cn('flex min-w-0 flex-col gap-1', isSingle ? 'w-1/2 min-w-40 items-start' : 'items-center')}
          >
            {/* A capture whose bytes are not here stands in as a file chip no wider than the image would be. */}
            <div className='w-full max-w-full overflow-hidden'>
              <ChatMessageMedia media={media[index]!} alt={`${caption} view`} />
            </div>
            <figcaption className='text-xs text-muted-foreground'>{caption}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** A settled capture: what it took on the line, its images and the host's note on opening. */
function CaptureCard({
  output,
  targetFile,
  savedView,
}: {
  readonly output: ScreenshotOutput;
  readonly targetFile: string | undefined;
  readonly savedView: string | undefined;
}): React.JSX.Element {
  const images = renderableScreenshots(output);
  const media = images.map((image) => screenshotImageMedia(image));
  const message = output.message?.trim();
  const hasBody = images.length > 0 || (message !== undefined && message !== '');

  return (
    <ChatToolCard className='@container' variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={hasBody}>
      <CaptureHeader
        verb='Captured'
        subject={capturedSubject(output.images)}
        targetFile={targetFile}
        savedView={savedView}
        trailing={
          /* The opened card shows the images themselves. */
          <span className='flex group-data-[state=open]/chat-tool-trigger:hidden'>
            <ChatMessageMediaThumbnails media={media} />
          </span>
        }
      />
      {hasBody ? (
        <ChatToolCardContent className='flex flex-col gap-1.5'>
          {message === undefined || message === '' ? undefined : (
            <ChatToolCardBody>
              <ChatToolProse text={message} />
            </ChatToolCardBody>
          )}
          {images.length === 0 ? undefined : (
            <ChatToolCardBody variant='plain'>
              <CaptureImages images={images} media={media} />
            </ChatToolCardBody>
          )}
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `screenshot` call: what it captured (a number of views, one view or sheet, or a saved
 * workbench view by name), the images on opening, and what the host says they leave out.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `screenshot` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolScreenshot({ part }: { readonly part: ScreenshotPart }): React.JSX.Element {
  const targetFile = part.input?.targetFile;
  const savedView = useSavedViewName(part.input?.workbenchView);

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <CaptureHeader
            verb='Capturing'
            /* No count until it settles: a 2D drawing answers several angles with its one view. */
            subject={(part.input?.angles?.length ?? 1) > 1 ? 'views' : undefined}
            targetFile={targetFile}
            savedView={savedView}
          />
        </ChatToolCard>
      );
    }

    case 'output-available': {
      return <CaptureCard output={part.output} targetFile={targetFile} savedView={savedView} />;
    }

    case 'output-error': {
      return (
        <ChatToolError
          errorText={part.errorText}
          action={`capture ${savedView ?? (targetFile === undefined || targetFile === '' ? 'the model' : targetFile)}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.screenshot} state: ${part.state}`);
    }
  }
}
