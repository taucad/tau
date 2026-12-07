import { Camera, XCircle } from 'lucide-react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatMessageMedia, ChatMessageMediaThumbnails } from '#routes/w.$workspace.$project/chat-message-media.js';
import type { ChatMedia } from '#routes/w.$workspace.$project/chat-message-media.js';

function FilenameLink({ targetFile }: { readonly targetFile: string }): React.JSX.Element {
  return <ViewerLink path={targetFile}>{targetFile}</ViewerLink>;
}

type ScreenshotOutput = Extract<AdmittedToolPart<typeof toolName.screenshot>, { state: 'output-available' }>['output'];
type ScreenshotImage = ScreenshotOutput['images'][number];

/** The captures the transcript can draw: inline `data:` images and the chat's own attachments. */
const renderableScreenshots = (output: ScreenshotOutput): ScreenshotImage[] =>
  output.images.filter((image) =>
    'dataUrl' in image ? image.dataUrl.startsWith('data:') : image.path.startsWith('attachments/'),
  );

const screenshotImageMedia = (image: ScreenshotImage): ChatMedia =>
  'dataUrl' in image
    ? { url: image.dataUrl, mediaType: image.dataUrl.slice(5, image.dataUrl.indexOf(';')) }
    : { url: image.path, mediaType: image.mimeType };

/**
 * The images a finished capture drew, in capture order: what its activity line previews.
 *
 * @param output - The capture's admitted output.
 * @returns Its drawable images as media.
 */
export const screenshotMedia = (output: ScreenshotOutput): readonly ChatMedia[] =>
  renderableScreenshots(output).map((image) => screenshotImageMedia(image));

export function ChatMessageToolScreenshot({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.screenshot>;
}): React.JSX.Element {
  const targetFile = part.input?.targetFile;

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const mode = part.input?.mode;
      const subjectNoun = mode === 'multi_angle' ? 'orthographic views' : 'screenshot';

      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Camera} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Capturing'>
                <ChatToolDescription>
                  {targetFile ? (
                    <>
                      {subjectNoun} of <FilenameLink targetFile={targetFile} />
                      ...
                    </>
                  ) : (
                    `${subjectNoun}...`
                  )}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output } = part;
      const allImages = output.images;
      const renderableImages = renderableScreenshots(output);
      const media = renderableImages.map((image) => screenshotImageMedia(image));
      const count = allImages.length;
      const noun = count === 1 ? 'screenshot' : 'screenshots';

      return (
        <ChatToolCard
          className='@container'
          variant='minimal'
          status='ready'
          isDefaultOpen={false}
          isCollapsible={renderableImages.length > 0}
        >
          <ChatToolCardHeader trailing={<ChatMessageMediaThumbnails media={media} />}>
            <ChatToolCardIcon icon={Camera} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Captured'>
                <ChatToolDescription>
                  {targetFile ? (
                    <>
                      {count} {noun} of <FilenameLink targetFile={targetFile} />
                    </>
                  ) : (
                    `${count} ${noun}`
                  )}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {renderableImages.length > 0 ? (
            <ChatToolCardContent>
              <div
                className={`grid gap-2 ${renderableImages.length === 1 ? 'grid-cols-1' : 'grid-cols-2 @md:grid-cols-3'}`}
              >
                {renderableImages.map((image, index) => (
                  <div
                    key={JSON.stringify([image.view, image.instance, image.angle])}
                    className='flex flex-col items-center gap-1'
                  >
                    <ChatMessageMedia media={media[index]!} alt={`${image.angle ?? image.view} view`} />
                    <span className='text-xs text-muted-foreground'>{image.angle ?? image.view}</span>
                  </div>
                ))}
              </div>
            </ChatToolCardContent>
          ) : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={XCircle} noun='screenshot' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.screenshot} state: ${part.state}`);
    }
  }
}
