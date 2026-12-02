// @vitest-environment jsdom
import * as React from 'react';
import { act, render as renderBare, screen, waitFor } from '@testing-library/react';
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
  downloadName: `item-${index + 1}.png`,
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
    expect(screen.getByRole('link', { name: 'Download item-3.png' })).toHaveAttribute('href', items[2]?.src);

    act(() => {
      carouselMock.select(3);
    });

    expect(screen.getByText('4 / 5')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download item-4.png' })).toHaveAttribute('href', items[3]?.src);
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

  it('should download a stored attachment from its object URL under its stored name', async () => {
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
        />,
      );

      const link = await screen.findByRole('link', { name: `Download ${attachmentHash}.png` });
      expect(link).toHaveAttribute('href', 'blob:stored-image');
      expect(link).toHaveAttribute('download', `${attachmentHash}.png`);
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
    await user.click(await screen.findByRole('button', { name: 'Mark up this image' }));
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
        markup={{ content: <p>Mark up surface</p>, title: 'Mark up image', description: 'Draw on it.' }}
      />,
    );
    expect(await screen.findByRole('dialog', { name: 'Mark up image' })).toHaveTextContent('Mark up surface');
    expect(screen.queryByRole('button', { name: 'Mark up this image' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Download/u })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /next slide/iu })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close image preview' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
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
    expect(screen.queryByRole('button', { name: 'Mark up this image' })).not.toBeInTheDocument();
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
