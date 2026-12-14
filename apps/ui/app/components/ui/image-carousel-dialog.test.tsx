// @vitest-environment jsdom
import * as React from 'react';
import { act, fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { mock } from 'vitest-mock-extended';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageCarouselDialog } from '#components/ui/image-carousel-dialog.js';
import type { ImageCarouselDialogItem } from '#components/ui/image-carousel-dialog.js';

const attachmentDirectory = '/projects/p1/.tau/chats/c1/attachments';
const attachmentHash = 'c'.repeat(64);
const readFile = vi.fn(async (_path: string) => new Uint8Array([137, 80, 78, 71]));
const fileManager = mock<FileManagerContextValue>({
  recordFiles: mock<FileManagerContextValue['recordFiles']>({ readFile }),
});

function FileManagerWrapper({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return <FileManagerContext.Provider value={fileManager}>{children}</FileManagerContext.Provider>;
}

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: FileManagerWrapper });

type MockCarouselOptions = {
  readonly loop?: boolean;
  readonly startIndex?: number;
};

type MockCarouselEvent = 'select' | 'reInit';

const carouselMock = vi.hoisted(() => {
  const listeners: Record<MockCarouselEvent, Set<() => void>> = {
    select: new Set(),
    reInit: new Set(),
  };
  const optionsHistory: MockCarouselOptions[] = [];
  const state = {
    selectedSnap: 0,
  };
  const api = {
    canScrollNext: vi.fn(() => true),
    canScrollPrev: vi.fn(() => true),
    off: vi.fn((eventName: MockCarouselEvent, handler: () => void) => {
      listeners[eventName].delete(handler);
      return api;
    }),
    on: vi.fn((eventName: MockCarouselEvent, handler: () => void) => {
      listeners[eventName].add(handler);
      return api;
    }),
    scrollNext: vi.fn(),
    scrollPrev: vi.fn(),
    scrollTo: vi.fn(),
    selectedScrollSnap: vi.fn(() => state.selectedSnap),
  };

  return {
    api,
    listeners,
    optionsHistory,
    reset() {
      state.selectedSnap = 0;
      listeners.select.clear();
      listeners.reInit.clear();
      optionsHistory.length = 0;
      api.canScrollNext.mockClear();
      api.canScrollPrev.mockClear();
      api.off.mockClear();
      api.on.mockClear();
      api.scrollNext.mockClear();
      api.scrollPrev.mockClear();
      api.scrollTo.mockClear();
      api.selectedScrollSnap.mockClear();
    },
    select(index: number) {
      state.selectedSnap = index;
      for (const handler of listeners.select) {
        handler();
      }
    },
  };
});

vi.mock('@taucad/ui/components/carousel', async () => {
  const ReactModule = await import('react');

  type MockCarouselProperties = React.ComponentProps<'div'> & {
    readonly opts?: MockCarouselOptions;
    readonly setApi?: (api: typeof carouselMock.api) => void;
  };

  const Carousel = ReactModule.forwardRef<HTMLDivElement, MockCarouselProperties>(function MockCarousel(
    { children, opts, setApi, ...properties },
    reference,
  ) {
    carouselMock.optionsHistory.push(opts ?? {});

    ReactModule.useEffect(() => {
      setApi?.(carouselMock.api);
    }, [setApi]);

    return (
      <div ref={reference} {...properties}>
        {children}
      </div>
    );
  });

  const CarouselContent = ReactModule.forwardRef<HTMLDivElement, React.ComponentProps<'div'>>(
    function MockCarouselContent({ children, ...properties }, reference) {
      return (
        <div ref={reference} {...properties}>
          {children}
        </div>
      );
    },
  );

  const CarouselItem = ReactModule.forwardRef<HTMLDivElement, React.ComponentProps<'div'>>(function MockCarouselItem(
    { children, ...properties },
    reference,
  ) {
    return (
      <div ref={reference} {...properties}>
        {children}
      </div>
    );
  });

  function CarouselPrevious(properties: React.ComponentProps<'button'>): React.JSX.Element {
    return (
      <button type='button' {...properties}>
        Previous slide
      </button>
    );
  }

  function CarouselNext(properties: React.ComponentProps<'button'>): React.JSX.Element {
    return (
      <button type='button' {...properties}>
        Next slide
      </button>
    );
  }

  return {
    Carousel,
    CarouselContent,
    CarouselItem,
    CarouselNext,
    CarouselPrevious,
  };
});

const items: ImageCarouselDialogItem[] = Array.from({ length: 5 }, (_, index) => ({
  id: `item-${index + 1}`,
  src: `data:image/svg+xml,item-${index + 1}`,
  mediaType: 'image/svg+xml',
  alt: `Item ${index + 1}`,
}));

describe('ImageCarouselDialog', () => {
  beforeEach(() => {
    carouselMock.reset();
  });

  it('should initialize Embla with the clicked image index and update chrome from select events only', async () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={2}
        isOpen
        items={items}
        onOpenChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(carouselMock.api.on).toHaveBeenCalledWith('select', expect.any(Function));
    });

    expect(carouselMock.optionsHistory.at(-1)).toMatchObject({ loop: true, startIndex: 2 });
    expect(screen.getByText('3 / 5')).toBeInTheDocument();

    act(() => {
      carouselMock.select(3);
    });

    expect(screen.getByText('4 / 5')).toBeInTheDocument();
    expect(carouselMock.api.scrollTo).not.toHaveBeenCalled();
    expect(carouselMock.optionsHistory.at(-1)).toMatchObject({ loop: true, startIndex: 2 });
  });

  it('should create each open session from the supplied initial index', async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen={false}
        items={items}
        onOpenChange={onOpenChange}
      />,
    );

    rerender(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={4}
        isOpen
        items={items}
        onOpenChange={onOpenChange}
      />,
    );

    await waitFor(() => {
      expect(carouselMock.optionsHistory.at(-1)).toMatchObject({ startIndex: 4 });
    });
    expect(screen.getByText('5 / 5')).toBeInTheDocument();

    rerender(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={4}
        isOpen={false}
        items={items}
        onOpenChange={onOpenChange}
      />,
    );
    rerender(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={1}
        isOpen
        items={items}
        onOpenChange={onOpenChange}
      />,
    );

    await waitFor(() => {
      expect(carouselMock.optionsHistory.at(-1)).toMatchObject({ startIndex: 1 });
    });
    expect(screen.getByText('2 / 5')).toBeInTheDocument();
  });

  it('should annotate a stored attachment from its object URL', async () => {
    const onMarkUp = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:stored-image', revokeObjectURL: vi.fn() }));
    try {
      const stored: ImageCarouselDialogItem = {
        id: 'stored',
        src: `attachments/${attachmentHash}.png`,
        mediaType: 'image/png',
        alt: 'Stored image',
      };
      render(
        <ImageCarouselDialog
          directory={attachmentDirectory}
          initialIndex={0}
          isOpen
          items={[stored]}
          onOpenChange={vi.fn()}
          onMarkUp={onMarkUp}
        />,
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Annotate image' }));
      expect(onMarkUp).toHaveBeenCalledWith({ src: 'blob:stored-image', mediaType: 'image/png' }, 0);
      expect(readFile).toHaveBeenCalledWith(`${attachmentDirectory}/${attachmentHash}.png`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should hand the shown image to mark up and stay open, when mark up is offered', async () => {
    const user = userEvent.setup();
    const onMarkUp = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={1}
        isOpen
        items={items}
        onOpenChange={onOpenChange}
        onMarkUp={onMarkUp}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'Annotate image' }));
    expect(onMarkUp).toHaveBeenCalledWith({ src: 'data:image/svg+xml,item-2', mediaType: 'image/svg+xml' }, 1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('should become the mark up surface in place while mark up is given', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={items}
        onOpenChange={onOpenChange}
        onMarkUp={vi.fn()}
        markup={<p>Mark up surface</p>}
      />,
    );
    expect(await screen.findByRole('dialog', { name: 'Mark up image' })).toHaveTextContent('Mark up surface');
    expect(screen.queryByRole('button', { name: 'Annotate image' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /next slide/iu })).not.toBeInTheDocument();
    // Mark up brings its own Save and Close: the viewer's column gives way. Escape still closes.
    expect(screen.queryByRole('button', { name: 'Close image preview' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('should keep Close apart and put Download, then Annotate, after the slide count in the bottom bar', async () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={items}
        onOpenChange={vi.fn()}
        onMarkUp={vi.fn()}
      />,
    );
    const annotate = await screen.findByRole('button', { name: 'Annotate image' });
    const close = screen.getByRole('button', { name: 'Close image preview' });
    const download = screen.getByRole('button', { name: 'Download image.svg' });
    const bar = document.querySelector<HTMLElement>('[data-image-carousel-nav]');
    expect(bar).toContainElement(screen.getByRole('button', { name: 'Next slide' }));
    expect(bar).toContainElement(annotate);
    expect(bar).not.toContainElement(close);
    expect(download.nextElementSibling).toBe(annotate);
  });

  it('should hold Annotate in place, disabled, until the shown image can be read', () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={[{ id: 'stored', src: `attachments/${attachmentHash}.png`, mediaType: 'image/png', alt: 'Stored' }]}
        onOpenChange={vi.fn()}
        onMarkUp={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Annotate image' })).toBeDisabled();
  });

  // ── Download ──────────────────────────────────────────────────────────────

  it('should save the shown slide under its name and tell the caller, by keyboard', async () => {
    const user = userEvent.setup();
    const saved: Array<{ href: string; download: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.href, download: this.download });
    });
    const onDownload = vi.fn();
    try {
      render(
        <ImageCarouselDialog
          directory={attachmentDirectory}
          initialIndex={1}
          isOpen
          items={items.map((item, index) => (index === 1 ? { ...item, downloadName: 'cable-notch.webp' } : item))}
          onOpenChange={vi.fn()}
          onDownload={onDownload}
        />,
      );
      const download = await screen.findByRole('button', { name: 'Download cable-notch.webp' });
      expect(download.tagName).toBe('BUTTON');
      /* The carousel takes focus a frame after the viewer opens: move to Download only after that frame. */
      await act(async () => {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
      expect(document.activeElement).toHaveAttribute('aria-label', 'Image preview carousel');
      download.focus();
      await user.keyboard('{Enter}');

      expect(saved).toEqual([{ href: 'data:image/svg+xml,item-2', download: 'cable-notch.webp' }]);
      expect(onDownload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'item-2' }), 1);
    } finally {
      click.mockRestore();
    }
  });

  it('should offer Download for a single image, named by its type when it has no name of its own', async () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={[{ id: 'one', src: 'data:image/jpeg;base64,AA==', mediaType: 'image/jpeg', alt: 'One' }]}
        onOpenChange={vi.fn()}
      />,
    );

    expect(await screen.findByRole('button', { name: 'Download image.jpg' })).toBeEnabled();
  });

  it('should keep Download disabled while the bytes are not on this device', async () => {
    readFile.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={[
          {
            id: 'gone',
            src: `attachments/${'d'.repeat(64)}.png`,
            mediaType: 'image/png',
            alt: 'Gone',
            downloadName: 'isometric.png',
          },
        ]}
        onOpenChange={vi.fn()}
      />,
    );

    const download = await screen.findByRole('button', { name: 'Download isometric.png' });
    await waitFor(() => {
      expect(screen.getByText('Not available on this device yet')).toBeInTheDocument();
    });
    expect(download).toBeDisabled();
  });

  it('should return from mark up to the slide that was marked up', async () => {
    const view = (markup?: React.ReactNode): React.JSX.Element => (
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={items}
        onOpenChange={vi.fn()}
        onMarkUp={vi.fn()}
        {...(markup === undefined ? {} : { markup })}
      />
    );
    const { rerender } = render(view());
    await waitFor(() => {
      expect(carouselMock.api.on).toHaveBeenCalledWith('select', expect.any(Function));
    });
    act(() => {
      carouselMock.select(3);
    });
    rerender(view(<p>Mark up surface</p>));
    rerender(view());
    await waitFor(() => {
      expect(carouselMock.optionsHistory.at(-1)).toMatchObject({ startIndex: 3 });
    });
    expect(screen.getByText('4 / 5')).toBeInTheDocument();
  });

  it('should offer no mark up when the host gives none', () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={items}
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Annotate image' })).not.toBeInTheDocument();
  });

  it('stays open when focus moves outside, as when a launching menu returns focus to its trigger', async () => {
    const onOpenChange = vi.fn();
    render(
      <>
        <button type='button'>Menu trigger</button>
        <ImageCarouselDialog
          items={[{ id: 'one', src: 'data:image/png;base64,AAAA', mediaType: 'image/png', alt: 'One' }]}
          directory={undefined}
          isOpen
          initialIndex={0}
          onOpenChange={onOpenChange}
        />
      </>,
    );
    await screen.findByRole('dialog', { name: 'Image preview carousel' });
    act(() => {
      screen.getByRole('button', { name: 'Menu trigger', hidden: true }).focus();
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole('dialog', { name: 'Image preview carousel' })).toBeInTheDocument();
  });

  it('should open on the shared overlay layer, with its backdrop, image and controls ordered inside it', async () => {
    render(
      <>
        <div data-testid='earlier-overlay' />
        <ImageCarouselDialog
          directory={attachmentDirectory}
          initialIndex={0}
          isOpen
          items={items}
          onOpenChange={vi.fn()}
        />
      </>,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Image preview carousel' });

    // One layer on z-50, last in <body>, so it stacks by open order like every other overlay.
    const layers = document.querySelectorAll('[data-slot=viewer-layer]');
    expect(layers).toHaveLength(1);
    const layer = layers[0]!;
    expect(layer).toHaveClass('z-50', 'isolate');
    expect(layer.parentElement).toBe(document.body);
    const bodyChildren = [...document.body.children];
    const page = screen.getByTestId('earlier-overlay').closest('body > *')!;
    expect(bodyChildren.indexOf(layer)).toBeGreaterThan(bodyChildren.indexOf(page));
    // Its parts order themselves inside the layer, whatever order their portals land in.
    const backdrop = layer.querySelector(':scope > [aria-hidden=true]');
    expect(backdrop).toHaveClass('z-0');
    expect(layer).toContainElement(dialog);
    expect(dialog).toHaveClass('z-1');
    for (const name of ['Close image preview', 'Previous slide', 'Next slide']) {
      const control = screen.getByRole('button', { name });
      expect(layer).toContainElement(control);
      expect(control.closest('.z-2')).not.toBeNull();
    }
  });

  it('should eager-load full dialog images', () => {
    render(
      <ImageCarouselDialog
        directory={attachmentDirectory}
        initialIndex={0}
        isOpen
        items={items}
        onOpenChange={vi.fn()}
      />,
    );

    for (const image of screen.getAllByRole('img')) {
      expect(image).toHaveAttribute('loading', 'eager');
    }
  });
});
