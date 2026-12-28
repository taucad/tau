/* oxlint-disable tau-lint/no-hardcoded-color -- Fixture colors are test-only visual sentinels for the image carousel e2e harness. */
import * as React from 'react';
import { ChatTextareaAttachmentRail } from '#components/chat/chat-textarea-image-strip.js';
import { ImageMarkup } from '#components/comments/image-markup-dialog.js';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import type { TileMarkupInput } from '#components/chat/chat-textarea-image-strip.js';
import { attachmentUrl } from '@taucad/chat-ui/utils/attachment.utils';
import { createAttachmentStore } from '@taucad/chat-ui/db/attachment-store';
import { useFileManager } from '#hooks/use-file-manager.js';
import type { StoredAttachment } from '@taucad/chat-ui/utils/attachment.utils';
import { getEnvironment } from '#environment.config.js';
import { annotationImageIdSchema } from '@taucad/chat/annotations';

type FixtureImage = {
  readonly label: string;
  readonly color: string;
};

const fixtureImages: readonly FixtureImage[] = [
  { label: 'Uploaded 1', color: '#e85d75' },
  { label: 'Uploaded 2', color: '#3a86ff' },
  { label: 'Uploaded 3', color: '#19a974' },
  { label: 'Uploaded 4', color: '#f4a261' },
  { label: 'Uploaded 5', color: '#7b2cbf' },
];

// A document before the images, so a phone-width spec can measure its chip's name against its remove button.
const fixtureDocument = {
  filename: 'bracket-mounting-specification-revision-c.pdf',
  bytes: new TextEncoder().encode('%PDF-1.4\n%fixture\n'),
} as const;

// The second image carries six comments, so a phone-width spec can measure its pin row against its tile.
const commentedImageIndex = 1;
const commentCount = 6;
const commentedImageId = annotationImageIdSchema.parse('fixture-commented');

const commentedMarkup = (url: string): TileMarkupInput => ({
  image: { id: commentedImageId, width: 960, height: 720, attachment: url, marks: [] },
  comments: Array.from({ length: commentCount }, (_, index) => ({
    number: index + 1,
    text: `Comment ${index + 1}`,
    image: commentedImageId,
    at: [0.12 + 0.14 * index, 0.5] as const,
  })),
});

// The rail renders stored attachments, so the fixture draws each image as a PNG and stores it like a paste would.
const fixtureDirectory = '/.tau/composers/e2e-chat-image-carousel/attachments';

const drawFixtureImage = async ({ color, label }: FixtureImage): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(960, 720);
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('The fixture needs a 2D canvas.');
  }
  context.fillStyle = color;
  context.fillRect(0, 0, 960, 720);
  context.strokeStyle = 'rgba(255,255,255,0.86)';
  context.lineWidth = 18;
  context.strokeRect(64, 64, 832, 592);
  context.fillStyle = 'white';
  context.font = '700 96px Arial, sans-serif';
  context.textAlign = 'center';
  context.fillText(label, 480, 384);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
};

export const loader = async (): Promise<Response> => {
  const environment = await getEnvironment();

  if (!environment.TAU_DEBUG) {
    // oxlint-disable-next-line typescript/only-throw-error -- React Router uses thrown Response objects for route control-flow.
    throw new Response('Not found', { status: 404 });
  }

  return Response.json({ ok: true });
};

const ChatImageCarouselDebugRoute = (): React.JSX.Element => {
  const { recordFiles } = useFileManager();
  const [attachments, setAttachments] = React.useState<readonly StoredAttachment[]>();
  // The fixture's own mark up record: the viewer turns into mark up in place, as the composer's does.
  const [annotations, setAnnotations] = React.useState<MessageAnnotations>();
  const renderMarkUp = React.useCallback(
    (index: number, onDone: () => void, onCancel: () => void): React.ReactNode => {
      const image = attachments?.[index];
      if (!image) {
        return undefined;
      }
      const url = attachmentUrl(image);
      return (
        <ImageMarkup
          key={url}
          url={url}
          mediaType={image.mediaType}
          directory={fixtureDirectory}
          record={{ annotations, setAnnotations, dropAttachments: () => undefined }}
          onDone={onDone}
          onCancel={onCancel}
        />
      );
    },
    [annotations, attachments],
  );

  const markupByAttachment = React.useMemo(() => {
    const commented = attachments?.filter(({ mediaType }) => mediaType === 'image/png')[commentedImageIndex];
    if (!commented) {
      return undefined;
    }
    const url = attachmentUrl(commented);
    return new Map([[url, commentedMarkup(url)]]);
  }, [attachments]);

  React.useEffect(() => {
    const store = createAttachmentStore(recordFiles, fixtureDirectory);
    const storeFixtures = async (): Promise<void> => {
      const documentAttachment = await store.put(
        new Uint8Array(fixtureDocument.bytes),
        'application/pdf',
        fixtureDocument.filename,
      );
      const images = await Promise.all(
        fixtureImages.map(async (fixtureImage) => store.put(await drawFixtureImage(fixtureImage), 'image/png')),
      );
      setAttachments([documentAttachment, ...images]);
    };
    // async-iife: bootstrap — the fixture renders nothing until its images are stored.
    void storeFixtures();
  }, [recordFiles]);

  return (
    <main className='flex min-h-screen items-end justify-center bg-background p-10'>
      <section className='w-80 rounded-xl border bg-background p-4 shadow-sm'>
        {attachments ? (
          <ChatTextareaAttachmentRail
            attachments={attachments}
            directory={fixtureDirectory}
            size='desktop'
            renderMarkUp={renderMarkUp}
            markupByAttachment={markupByAttachment}
            onRemove={(index) => {
              setAttachments((current) => current?.filter((_, attachmentIndex) => attachmentIndex !== index));
            }}
          />
        ) : undefined}
      </section>
    </main>
  );
};

export default ChatImageCarouselDebugRoute;
