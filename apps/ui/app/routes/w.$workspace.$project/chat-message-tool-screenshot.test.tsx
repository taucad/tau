// @vitest-environment jsdom
import { workbenchViewIdSchema } from '@taucad/workbench';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import {
  ChatMessageToolScreenshot,
  capturedSubject,
} from '#routes/w.$workspace.$project/chat-message-tool-screenshot.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('@taucad/chat-ui/components/chat-tool-card', () => ({
  ChatToolCard({
    children,
    className,
  }: {
    readonly children: React.ReactNode;
    readonly className?: string;
  }): React.JSX.Element {
    return (
      <div data-testid='chat-tool-card' data-classname={className ?? ''}>
        {children}
      </div>
    );
  },
  ChatToolCardHeader({
    children,
    className,
    trailing,
  }: {
    readonly children: React.ReactNode;
    readonly className?: string;
    readonly trailing?: React.ReactNode;
  }): React.JSX.Element {
    return (
      <div data-testid='chat-tool-card-header' data-classname={className ?? ''}>
        {children}
        <span data-testid='chat-tool-card-trailing'>{trailing}</span>
      </div>
    );
  },
  ChatToolCardIcon({ tone }: { readonly tone?: string }): React.JSX.Element {
    return <span data-testid='chat-tool-card-icon' data-tone={tone ?? ''} />;
  },
  ChatToolCardTitle({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card-title'>{children}</div>;
  },
  ChatToolCardContent({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div>{children}</div>;
  },
  ChatToolCardBody({
    children,
    variant = 'ruled',
  }: {
    readonly children: React.ReactNode;
    readonly variant?: string;
  }): React.JSX.Element {
    return (
      <div data-slot='tool-card-body' data-variant={variant}>
        {children}
      </div>
    );
  },
}));

vi.mock('@taucad/chat-ui/components/chat-tool-text', () => ({
  ChatToolDescription({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <span data-testid='chat-tool-description'>{children}</span>;
  },
}));

vi.mock('@taucad/chat-ui/components/chat-tool-label', () => ({
  ChatToolLabel({
    verb,
    children,
  }: {
    readonly verb: React.ReactNode;
    readonly children?: React.ReactNode;
  }): React.JSX.Element {
    return (
      <span data-testid='chat-tool-label'>
        <span data-testid='chat-tool-verb'>{verb}</span>
        {children ? <> {children}</> : undefined}
      </span>
    );
  },
}));

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError({ errorText, action }: { readonly errorText: string; readonly action?: string }): React.JSX.Element {
    return (
      <div data-testid='chat-tool-error' data-action={action}>
        {errorText}
      </div>
    );
  },
}));

const viewRecords = vi.hoisted(() => new Map<string, { name?: string; camera: { kind: 'preset'; preset: string } }>());

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ viewRecords }),
}));

vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink({ children, path }: { readonly children: React.ReactNode; readonly path: string }): React.JSX.Element {
    return (
      <a data-testid='viewer-link' data-path={path} href={`#${path}`}>
        {children}
      </a>
    );
  },
}));

type ScreenshotInvocation = ToolInvocation<typeof toolName.screenshot>;
type ScreenshotOutputAvailable = Extract<ScreenshotInvocation, { state: 'output-available' }>;
type ScreenshotInputAvailable = Extract<ScreenshotInvocation, { state: 'input-available' }>;

type Angles = ScreenshotInputAvailable['input']['angles'];

/** The isometric default, and the six orthographic angles that replaced `multi_angle`. */
const isometric: Angles = ['isometric'];
const sixAngles: Angles = ['front', 'back', 'right', 'left', 'top', 'bottom'];

const buildOutputPart = (
  targetFile: string,
  angles: Angles,
  output: ScreenshotOutputAvailable['output'],
): ScreenshotOutputAvailable => ({
  toolCallId: 'tc_1',
  state: 'output-available',
  input: { angles, targetFile },
  output,
});

const buildInputPart = (targetFile: string, angles: Angles): ScreenshotInputAvailable => ({
  toolCallId: 'tc_1',
  state: 'input-available',
  input: { angles, targetFile },
});

afterEach(() => {
  cleanup();
  viewRecords.clear();
});

/** Images the card body draws, not the header's thumbnails. */
const bodyImages = (): HTMLElement[] =>
  screen.getAllByRole('img').filter((image) => !screen.getByTestId('chat-tool-card-trailing').contains(image));

describe('ChatMessageToolScreenshot — file-aware titles', () => {
  it('should name the angle it captured of a file, with a muted icon and a half-width image', () => {
    const part = buildOutputPart('lib/skids.ts', isometric, {
      images: [{ view: 'model', angle: 'isometric', dataUrl: 'data:image/png;base64,abc' }],
    });

    render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Captured isometric view of lib/skids.ts');
    expect(screen.getByTestId('viewer-link').dataset['path']).toBe('lib/skids.ts');
    expect(screen.getByTestId('chat-tool-card-icon').dataset['tone']).toBe('');
    const [image] = bodyImages();
    expect(image).toHaveAccessibleName('isometric view');
    expect(image!.closest('figure')?.className).toContain('w-1/2');
    expect(screen.getByText('isometric', { selector: 'figcaption' })).toBeInTheDocument();
  });

  it('should hide the header thumbnails once the card is open', () => {
    const part = buildOutputPart('main.ts', isometric, {
      images: [{ view: 'model', angle: 'front', dataUrl: 'data:image/png;base64,abc' }],
    });

    render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    const thumbnails = screen.getByTestId('chat-tool-card-trailing').firstElementChild;
    expect(thumbnails?.className).toContain('group-data-[state=open]/chat-tool-trigger:hidden');
  });

  it('should render all six canonical views in order with responsive containment', () => {
    const views = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const;
    const part = buildOutputPart('main.ts', sixAngles, {
      images: views.map((angle) => ({ view: 'model', angle, dataUrl: `data:image/png;base64,${angle}` })),
    });

    const { container } = render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Captured 6 views of main.ts');
    expect(screen.getByTestId('chat-tool-card').dataset['classname']).toBe('@container');
    const grid = container.querySelector('.grid');
    expect(grid?.className).toContain('grid-cols-2');
    expect(grid?.className).toContain('@md:grid-cols-3');
    const images = bodyImages();
    expect(images.map((image) => image.getAttribute('alt'))).toEqual(views.map((view) => `${view} view`));
    for (const image of images) {
      expect(image.className).toContain('object-contain');
    }
  });

  it('should caption a drawing by its sheet', () => {
    const part = buildOutputPart('drawing.ts', isometric, {
      images: [{ view: 'drawing', instance: 'A1', dataUrl: 'data:image/png;base64,abc' }],
    });

    render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Captured sheet A1 of drawing.ts');
    expect(screen.getByText('A1', { selector: 'figcaption' })).toBeInTheDocument();
  });

  it('should name a saved workbench view and show the host note', () => {
    viewRecords.set('front-cut', { name: 'Floor plan', camera: { kind: 'preset', preset: 'top' } });
    const part: ScreenshotOutputAvailable = {
      toolCallId: 'tc_1',
      state: 'output-available',
      input: { angles: ['isometric'], workbenchView: workbenchViewIdSchema.parse('front-cut') },
      output: {
        images: [{ view: 'model', angle: 'top', dataUrl: 'data:image/png;base64,abc' }],
        message: 'The image leaves out the `section` cut.',
      },
    };

    render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Captured Floor plan');
    expect(screen.getByText('section').tagName).toBe('CODE');
    /* X6: the note is text in the ruled body; the images sit in the plain one, at the same indent. */
    expect(screen.getByText('section').closest('[data-slot="tool-card-body"]')).toHaveAttribute(
      'data-variant',
      'ruled',
    );
    expect(screen.getByText('top', { selector: 'figcaption' }).closest('[data-slot="tool-card-body"]')).toHaveAttribute(
      'data-variant',
      'plain',
    );
  });

  it('should name a stored capture by what it shows when its bytes are not here', () => {
    const part = buildOutputPart('main.ts', isometric, {
      images: [
        {
          view: 'model',
          angle: 'front',
          path: `attachments/${'a'.repeat(64)}.png`,
          mimeType: 'image/png',
          byteLength: 2048,
          sha256: 'b'.repeat(64),
        },
      ],
    });

    render(<ChatMessageToolScreenshot part={admittedForTest(part)} />);

    expect(document.body.textContent).not.toContain('a'.repeat(16));
  });

  it('should retain distinct view, instance and angle identities when captures reorder', () => {
    const images: ScreenshotOutputAvailable['output']['images'] = [
      { view: 'model', instance: 'Assembly', angle: 'front', dataUrl: 'data:image/png;base64,AQ==' },
      { view: 'model', instance: 'Detail', angle: 'front', dataUrl: 'data:image/png;base64,Ag==' },
      { view: 'model', instance: 'Detail', angle: 'back', dataUrl: 'data:image/png;base64,Aw==' },
      { view: 'alternate', instance: 'Detail', angle: 'back', dataUrl: 'data:image/png;base64,BA==' },
    ];
    const consoleError = vi.spyOn(console, 'error');
    try {
      const { rerender } = render(
        <ChatMessageToolScreenshot
          part={admittedForTest(admittedForTest(buildOutputPart('main.ts', sixAngles, { images })))}
        />,
      );
      const reordered = images.toReversed();
      rerender(
        <ChatMessageToolScreenshot
          part={admittedForTest(admittedForTest(buildOutputPart('main.ts', sixAngles, { images: reordered })))}
        />,
      );

      expect(screen.getAllByRole('img').map((image) => image.getAttribute('src'))).toEqual(
        reordered.map((image) => ('dataUrl' in image ? image.dataUrl : image.path)),
      );
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('should say it is capturing views of a file without promising how many, with one ellipsis', () => {
    render(<ChatMessageToolScreenshot part={admittedForTest(buildInputPart('lib/skids.ts', sixAngles))} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Capturing views of lib/skids.ts…');
    expect(screen.getByTestId('viewer-link').dataset['path']).toBe('lib/skids.ts');
  });

  it('should say it is capturing a file at the isometric default', () => {
    render(<ChatMessageToolScreenshot part={admittedForTest(buildInputPart('main.ts', isometric))} />);

    expect(screen.getByTestId('chat-tool-card-title').textContent).toBe('Capturing main.ts…');
  });

  it('should name what it could not capture when the call fails', () => {
    render(
      <ChatMessageToolScreenshot
        part={admittedForTest({
          toolCallId: 'tc_1',
          state: 'output-error',
          input: { angles: ['isometric'], targetFile: 'main.ts' },
          errorText: 'No viewer.',
        })}
      />,
    );

    expect(screen.getByTestId('chat-tool-error').dataset['action']).toBe('capture main.ts');
  });
});

describe('capturedSubject', () => {
  it('should name one view by its angle and many by their count', () => {
    expect(capturedSubject([{ view: 'model', angle: 'top' }])).toBe('top view');
    expect(capturedSubject([{ view: 'model' }, { view: 'model' }])).toBe('2 views');
    expect(capturedSubject([{ view: 'section' }])).toBe('section view');
  });
});
