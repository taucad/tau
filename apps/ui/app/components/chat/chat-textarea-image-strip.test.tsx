// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { mock } from 'vitest-mock-extended';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { ChatTextareaAttachmentRail } from '#components/chat/chat-textarea-image-strip.js';
import type { DraftAttachment } from '@taucad/chat-ui/hooks/draft.machine';
import { storedRef } from '@taucad/chat-ui/utils/attachment.test-utils';
import { annotationImageIdSchema } from '@taucad/chat/annotations';

const directory = '/.tau/composers/chats/p1/c1/attachments';
const stored = (digit: string): DraftAttachment =>
  storedRef({ hash: digit.repeat(64), mediaType: 'image/png', byteLength: 4 });
const images = ['1', '2', '3'].map((digit) => stored(digit));
const fiveImages = [...images, stored('4'), stored('5')];
const pdf: DraftAttachment = storedRef({
  hash: 'f'.repeat(64),
  mediaType: 'application/pdf',
  byteLength: 3 * 1024 * 1024,
  filename: 'bracket-spec.pdf',
});

// Every stored file reads back as bytes of its declared size, named by its path.
const readFile = vi.fn(async (path: string) => new Uint8Array(path.endsWith('.pdf') ? 3 * 1024 * 1024 : 4));
const fileManager = mock<FileManagerContextValue>({
  recordFiles: mock<FileManagerContextValue['recordFiles']>({ readFile }),
});

function FileManagerWrapper({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <FileManagerContext.Provider value={fileManager}>{children}</FileManagerContext.Provider>;
}

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: FileManagerWrapper });

beforeEach(() => {
  // A tile's drawing is TileMarkup's own test; here the canvas has no context, whichever test loads it first.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  let created = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => {
        created += 1;
        return `blob:object-${created}`;
      },
      revokeObjectURL: vi.fn(),
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pinnedUrl = `attachments/${'2'.repeat(64)}.png`;

describe('ChatTextareaAttachmentRail', () => {
  it('should mark up an image in place from the viewer, with no pencil on its tile', async () => {
    const renderMarkUp = vi.fn((index: number, onDone: () => void, onCancel: () => void) => (
      <>
        <button type='button' onClick={onDone}>{`Marking up ${index}`}</button>
        <button type='button' onClick={onCancel}>
          Close mark up
        </button>
      </>
    ));
    render(
      <ChatTextareaAttachmentRail
        attachments={[images[0]!, pdf, images[1]!]}
        directory={directory}
        size='desktop'
        onRemove={vi.fn()}
        renderMarkUp={renderMarkUp}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Mark up/u })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open uploaded image 2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Annotate image' }));
    // The same viewer turns into mark up, on the attachment it showed.
    await screen.findByRole('button', { name: 'Marking up 2' });
    expect(screen.getByRole('dialog', { name: 'Mark up image' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annotate image' })).not.toBeInTheDocument();
    // Close returns to the viewer, still open on the same image.
    fireEvent.click(screen.getByRole('button', { name: 'Close mark up' }));
    expect(await screen.findByRole('dialog', { name: 'Image preview carousel' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Annotate image' }));
    const marking = await screen.findByRole('button', { name: 'Marking up 2' });
    fireEvent.click(marking);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('should open a picture with comments straight in mark up, and one without in the viewer', async () => {
    const renderMarkUp = vi.fn((index: number) => <button type='button'>{`Marking up ${index}`}</button>);
    render(
      <ChatTextareaAttachmentRail
        attachments={[images[0]!, pdf, images[1]!]}
        directory={directory}
        size='desktop'
        onRemove={vi.fn()}
        renderMarkUp={renderMarkUp}
        markupByAttachment={
          new Map([
            [
              pinnedUrl,
              {
                image: {
                  id: annotationImageIdSchema.parse('img-1'),
                  width: 400,
                  height: 300,
                  attachment: pinnedUrl,
                  marks: [],
                },
                comments: [{ number: 1, text: 'Here', image: annotationImageIdSchema.parse('img-1'), at: [0.2, 0.2] }],
              },
            ],
          ])
        }
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open uploaded image 2' }));
    await screen.findByRole('button', { name: 'Marking up 2' });
    expect(screen.getByRole('dialog', { name: 'Mark up image' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open uploaded image 1' }));
    expect(await screen.findByRole('dialog', { name: 'Image preview carousel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Marking up/u })).not.toBeInTheDocument();
  });

  it('should show the numbers of the comments pinned on an image', () => {
    render(
      <ChatTextareaAttachmentRail
        attachments={[images[0]!, pdf, images[1]!]}
        directory={directory}
        size='desktop'
        onRemove={vi.fn()}
        markupByAttachment={
          new Map([
            [
              pinnedUrl,
              {
                image: {
                  id: annotationImageIdSchema.parse('img-1'),
                  width: 400,
                  height: 300,
                  attachment: pinnedUrl,
                  marks: [],
                },
                comments: [
                  { number: 1, text: 'Here', image: annotationImageIdSchema.parse('img-1'), at: [0.2, 0.2] },
                  { number: 3, text: 'There', image: annotationImageIdSchema.parse('img-1'), at: [0.6, 0.4] },
                ],
              },
            ],
          ])
        }
      />,
    );
    expect(screen.getByLabelText('Comments 1, 3')).toBeInTheDocument();
  });

  it.each([
    { count: 3, pins: ['1', '2', '3'] },
    { count: 6, pins: ['1', '2', '+4'] },
  ])('should show $count comments as one row of pins $pins, naming every number', ({ count, pins }) => {
    const numbers = Array.from({ length: count }, (_, index) => index + 1);
    render(
      <ChatTextareaAttachmentRail
        attachments={images}
        directory={directory}
        size='desktop'
        onRemove={vi.fn()}
        markupByAttachment={
          new Map([
            [
              pinnedUrl,
              {
                image: {
                  id: annotationImageIdSchema.parse('img-1'),
                  width: 400,
                  height: 300,
                  attachment: pinnedUrl,
                  marks: [],
                },
                comments: numbers.map((number) => ({
                  number,
                  text: `Comment ${number}`,
                  image: annotationImageIdSchema.parse('img-1'),
                  at: [0.1 * number, 0.5] as const,
                })),
              },
            ],
          ])
        }
      />,
    );
    const row = screen.getByLabelText(`Comments ${numbers.join(', ')}`);
    expect([...row.children].map((pin) => pin.textContent)).toStrictEqual(pins);
    expect(row.className).not.toContain('flex-wrap');
  });

  it('should draw the pins and marks of a marked up image over its tile only', async () => {
    render(
      <ChatTextareaAttachmentRail
        attachments={images}
        directory={directory}
        size='desktop'
        onRemove={vi.fn()}
        markupByAttachment={
          new Map([
            [
              pinnedUrl,
              {
                image: {
                  id: annotationImageIdSchema.parse('img-1'),
                  width: 400,
                  height: 300,
                  attachment: pinnedUrl,
                  marks: [{ kind: 'rectangle', from: [0.1, 0.1], to: [0.4, 0.4] }],
                },
                comments: [],
              },
            ],
          ])
        }
      />,
    );
    const drawing = await screen.findByTestId('tile-markup');
    expect(drawing.closest('button')).toHaveAccessibleName('Open uploaded image 2');
    expect(screen.getAllByTestId('tile-markup')).toHaveLength(1);
  });

  it('should offer no mark up while comment pins are off', () => {
    render(<ChatTextareaAttachmentRail attachments={images} directory={directory} size='desktop' onRemove={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Mark up/u })).not.toBeInTheDocument();
  });

  it('renders desktop attachments as a large horizontal image strip without text-chip labels', async () => {
    render(<ChatTextareaAttachmentRail attachments={images} directory={directory} size='desktop' onRemove={vi.fn()} />);

    const strip = screen.getByLabelText('Attachments');
    expect(strip.className).toContain('overflow-x-auto');
    expect(strip.className).toContain('overflow-y-hidden');
    expect(strip.className).toContain('scroll-shadows-x');
    expect(strip.firstElementChild?.className).toContain('flex-nowrap');
    expect(screen.queryByText('Image')).toBeNull();

    await waitFor(() => {
      expect(screen.getAllByRole('img')[0]?.tagName).toBe('IMG');
    });
    const renderedImages = screen.getAllByRole('img');
    expect(renderedImages).toHaveLength(images.length);
    expect(renderedImages[0]?.parentElement?.className).toContain('size-30');
    for (const image of renderedImages) {
      expect(image).toHaveAttribute('loading', 'lazy');
    }
  });

  it('keeps a fixed desktop gap matching the composer image inset', () => {
    render(
      <ChatTextareaAttachmentRail attachments={fiveImages} directory={directory} size='desktop' onRemove={vi.fn()} />,
    );

    const strip = screen.getByLabelText('Attachments');
    expect(strip.firstElementChild?.className).toContain('min-w-full');
    expect(strip.firstElementChild?.className).toContain('justify-start');
    expect(strip.firstElementChild?.className).toContain('gap-3');
    expect(strip.firstElementChild?.className).not.toContain('justify-between');
  });

  it('should translate vertical wheel input and release it at the horizontal boundary', () => {
    render(
      <ChatTextareaAttachmentRail attachments={fiveImages} directory={directory} size='desktop' onRemove={vi.fn()} />,
    );
    const strip = screen.getByLabelText('Attachments');
    Object.defineProperties(strip, {
      clientWidth: { configurable: true, value: 200 },
      scrollLeft: { configurable: true, value: 0, writable: true },
      scrollWidth: { configurable: true, value: 500 },
    });

    const movement = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
    strip.dispatchEvent(movement);

    expect(strip.scrollLeft).toBe(80);
    expect(movement.defaultPrevented).toBe(true);

    strip.scrollLeft = 300;
    const boundary = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
    strip.dispatchEvent(boundary);

    expect(strip.scrollLeft).toBe(300);
    expect(boundary.defaultPrevented).toBe(false);
  });

  it('renders mobile attachments larger than the old compact thumbnails', async () => {
    render(<ChatTextareaAttachmentRail attachments={images} directory={directory} size='mobile' onRemove={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getAllByRole('img')[0]?.parentElement?.className).toContain('size-21');
    });
  });

  it('keeps remove buttons inside thumbnails and removes the requested image', () => {
    const onRemoveImage = vi.fn();
    render(
      <ChatTextareaAttachmentRail attachments={images} directory={directory} size='desktop' onRemove={onRemoveImage} />,
    );

    const secondRemoveButton = screen.getByRole('button', { name: 'Remove uploaded image 2' });
    expect(secondRemoveButton.className).toContain('top-1');
    expect(secondRemoveButton.className).toContain('right-1');
    expect(secondRemoveButton.className).not.toContain('-top');
    expect(secondRemoveButton.className).not.toContain('-right');

    fireEvent.click(secondRemoveButton);

    expect(onRemoveImage).toHaveBeenCalledWith(1);
  });

  it('opens a carousel dialog at the clicked image', async () => {
    render(<ChatTextareaAttachmentRail attachments={images} directory={directory} size='desktop' onRemove={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open uploaded image 2' }));

    expect(screen.getByRole('region', { name: 'Image preview carousel' })).toBeInTheDocument();
    const previousButton = screen.getByRole('button', { name: 'Previous slide' });
    const nextButton = screen.getByRole('button', { name: 'Next slide' });
    expect(previousButton.className).toContain('size-10');
    expect(nextButton.className).toContain('size-10');
    // The viewer offers no download.
    expect(screen.queryByRole('link', { name: /^Download/u })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close image preview' })).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Image preview carousel' });
    expect(dialog.className).toContain('bg-transparent');
    expect(dialog.className).toContain('border-0');
    expect(dialog.className).toContain('p-0');
    expect(dialog.className).toContain('shadow-none');
    expect(dialog.className).not.toContain('bg-background');
    // Previous, count and next share one bar at the bottom, in that order.
    const counter = screen.getByText('2 / 3');
    const navBar = counter.parentElement!;
    expect(navBar.className).toContain('fixed');
    expect(navBar.className).toContain('bottom-4');
    expect([...navBar.children]).toEqual([previousButton, counter, nextButton]);
    expect(counter.className).toContain('h-10');
    expect(counter.className).toContain('text-sm');
    expect(
      screen.getAllByRole('img', { name: 'Uploaded 2' }).some((image) => image.getAttribute('loading') === 'eager'),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  it('hides carousel navigation chrome for a single image', async () => {
    render(
      <ChatTextareaAttachmentRail attachments={[images[0]!]} directory={directory} size='desktop' onRemove={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open uploaded image 1' }));

    expect(screen.getByRole('region', { name: 'Image preview carousel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous slide' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next slide' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Download/u })).not.toBeInTheDocument();
    const closeButton = screen.getByRole('button', { name: 'Close image preview' });
    expect(closeButton).toBeInTheDocument();
    expect(screen.queryByText('1 / 1')).toBeNull();
    fireEvent.click(closeButton);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  it('shows a stored PDF as a document chip with its name and size, removable by name', async () => {
    const onRemove = vi.fn();
    render(
      <ChatTextareaAttachmentRail
        attachments={[images[0]!, pdf]}
        directory={directory}
        size='desktop'
        onRemove={onRemove}
      />,
    );

    expect(await screen.findByRole('link', { name: 'bracket-spec.pdf' })).toHaveAttribute(
      'download',
      'bracket-spec.pdf',
    );
    expect(screen.getByText('PDF · 3.0 MB')).toBeInTheDocument();
    expect(readFile).toHaveBeenCalledWith(`${directory}/${pdf.hash}.pdf`);

    fireEvent.click(screen.getByRole('button', { name: 'Remove bracket-spec.pdf' }));
    expect(onRemove).toHaveBeenCalledWith(1);
  });

  it('renders the send-block reason beside the attachments', () => {
    render(
      <ChatTextareaAttachmentRail
        attachments={[pdf]}
        directory={directory}
        blockReason="Vision can't read PDFs. Remove the PDF or pick another model."
        size='desktop'
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      "Vision can't read PDFs. Remove the PDF or pick another model.",
    );
  });
  describe('pending images', () => {
    it("should hold a converting image's slot after the stored images and say so", async () => {
      render(
        <ChatTextareaAttachmentRail
          attachments={[images[0]!]}
          pendingImages={[{ isConverting: true }]}
          directory={directory}
          size='desktop'
          onRemove={vi.fn()}
        />,
      );

      const placeholder = screen.getByRole('status');
      expect(placeholder).toHaveAttribute('aria-busy', 'true');
      expect(placeholder).toHaveTextContent('Converting image…');
      await waitFor(() => {
        expect(screen.getAllByRole('img')).toHaveLength(1);
      });
      const thumbnail = screen.getByRole('button', { name: 'Open uploaded image 1' });
      expect(thumbnail.compareDocumentPosition(placeholder)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(placeholder).toHaveClass('size-30', 'rounded-md', 'border');
      expect(thumbnail).toHaveClass('size-30', 'rounded-md', 'border');
    });

    it("should draw the skeleton as the thumbnail's own shape, hidden from assistive technology", () => {
      render(
        <ChatTextareaAttachmentRail
          attachments={[]}
          pendingImages={[{ isConverting: true }]}
          directory={directory}
          size='mobile'
          onRemove={vi.fn()}
        />,
      );

      const placeholder = screen.getByRole('status');
      expect(placeholder).toHaveClass('size-21');
      const skeleton = placeholder.querySelector('[data-slot=skeleton]');
      expect(skeleton).toHaveAttribute('aria-hidden', 'true');
      expect(skeleton).toHaveClass('size-full', 'motion-reduce:animate-none');
      expect(screen.getByLabelText('Attachments')).toBeInTheDocument();
    });

    it('should say adding for an image that needs no converting', () => {
      render(
        <ChatTextareaAttachmentRail
          attachments={[]}
          pendingImages={[{ isConverting: false }, { isConverting: true }]}
          directory={directory}
          size='desktop'
          onRemove={vi.fn()}
        />,
      );

      expect(screen.getAllByRole('status').map((status) => status.textContent)).toEqual([
        'Adding image…',
        'Converting image…',
      ]);
      expect(screen.queryByRole('button', { name: /^Remove/u })).toBeNull();
    });

    it('should render nothing with no attachments and nothing pending', () => {
      const { container } = render(
        <ChatTextareaAttachmentRail
          attachments={[]}
          pendingImages={[]}
          directory={directory}
          size='desktop'
          onRemove={vi.fn()}
        />,
      );

      expect(container).toBeEmptyDOMElement();
    });
  });
});
