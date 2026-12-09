// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { EvaluateModelOutput, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import type { KernelIssue } from '@taucad/runtime';
import { CheckCircle } from 'lucide-react';
import {
  ChatMessageToolGetKernelResult,
  readingOf,
  renderFacts,
} from '#routes/w.$workspace.$project/chat-message-tool-get-kernel-result.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action?: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));

vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink: ({ children, path }: { readonly children: React.ReactNode; readonly path: string }) => (
    <a href={`#viewer:${path}`}>{children}</a>
  ),
}));

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children, path }: { readonly children: React.ReactNode; readonly path: string }) => (
    <a href={`#file:${path}`}>{children}</a>
  ),
}));

type Invocation = ToolInvocation<typeof toolName.evaluateModel>;

const targetFile = 'models/bracket.ts';

const settled = (output: EvaluateModelOutput): Invocation => ({
  toolCallId: 'evaluate-1',
  state: 'output-available',
  input: { targetFile },
  output,
});

const issue = (overrides: Partial<KernelIssue> & Pick<KernelIssue, 'severity' | 'message'>): KernelIssue => ({
  code: 'RUNTIME',
  ...overrides,
});

const renderPart = (part: Invocation) => render(<ChatMessageToolGetKernelResult part={admittedForTest(part)} />);

/** The header: everything the trigger reads, as one string. */
const header = (): string => screen.getAllByRole('button')[0]?.textContent ?? '';

afterEach(cleanup);

describe('readingOf', () => {
  it('should take a ready verdict from status even when an issue is an error', () => {
    expect(readingOf({ status: 'ready', kernelIssues: [issue({ severity: 'error', message: 'x' })] }).verb).toBe(
      'Rendered',
    );
  });

  it('should read invalid geometry as rendered, with its own note', () => {
    const reading = readingOf({
      status: 'error',
      kernelIssues: [issue({ code: 'GEOMETRY_INVALID', severity: 'error', message: 'The solid is open.' })],
    });
    expect(reading).toMatchObject({ verb: 'Rendered', suffix: 'geometry invalid', tone: 'error' });
  });

  it('should count errors and warnings of a failed render', () => {
    const kernelIssues = [
      ...Array.from({ length: 10 }, () => issue({ severity: 'error', message: 'e' })),
      ...Array.from({ length: 20 }, () => issue({ severity: 'warning', message: 'w' })),
    ];
    expect(readingOf({ status: 'error', kernelIssues })).toMatchObject({
      verb: 'Couldn’t render',
      suffix: '10 errors, 20 warnings',
      tone: 'error',
    });
  });

  /* R14: the glyph reports the step. A ready render with warnings keeps its success glyph, untoned, and counts them. */
  it('should keep the success glyph with no tone on a ready render with warnings', () => {
    const reading = readingOf({
      status: 'ready',
      kernelIssues: Array.from({ length: 29 }, () => issue({ severity: 'warning', message: 'w' })),
    });
    expect(reading).toMatchObject({ verb: 'Rendered', suffix: '29 warnings', status: 'ready' });
    expect(reading.icon).toBe(CheckCircle);
    expect(reading.tone).toBeUndefined();
  });
});

describe('renderFacts', () => {
  it('should say the size, the parts and what the build cost', () => {
    expect(
      renderFacts({
        summary: {
          bounds: {
            min: { x: 0, y: 0, z: 0 },
            max: { x: 80, y: 40, z: 12.5 },
            size: { x: 80, y: 40, z: 12.5 },
            unit: 'mm',
          },
          componentCount: 3,
          triangles: 10,
          vertices: 8,
        },
        build: { reused: false, elapsed: 1240 },
      }),
    ).toBe('80 × 40 × 12.5 mm · 3 parts · built in 1.2 s');
  });

  it('should say a reused build in a sentence of its own', () => {
    expect(renderFacts({ build: { reused: true, elapsed: 2 } })).toBe('Reused an earlier build');
  });

  it('should say nothing when the result says none of it', () => {
    expect(renderFacts({})).toBeUndefined();
  });
});

describe('ChatMessageToolGetKernelResult', () => {
  it('should read a pending render with its file and one ellipsis', () => {
    renderPart({ toolCallId: 'evaluate-1', state: 'input-available', input: { targetFile } });
    expect(screen.getByText('Rendering').parentElement?.textContent).toBe(`Rendering ${targetFile}…`);
  });

  it('should read a pending render with no file yet as the model', () => {
    renderPart({ toolCallId: 'evaluate-1', state: 'input-streaming', input: undefined });
    expect(screen.getByText('Rendering').parentElement?.textContent).toBe('Rendering model…');
  });

  it('should show a ready render’s facts on opening', async () => {
    renderPart(settled({ status: 'ready', build: { reused: false, elapsed: 450 } }));
    expect(header()).toBe(`Rendered ${targetFile}`);
    await userEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Built in 450 ms')).toBeInTheDocument();
  });

  it('should not open a ready render the result says nothing more about', () => {
    renderPart(settled({ status: 'ready' }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should count the issues after the file, and place each one by line and column in that file', async () => {
    renderPart(
      settled({
        status: 'error',
        kernelIssues: [
          issue({
            severity: 'error',
            message: 'Parameter `holeCount` is unused.',
            location: { fileName: targetFile, startLineNumber: 12, startColumn: 7 },
          }),
          issue({
            severity: 'warning',
            message: 'Elsewhere.',
            location: { fileName: 'lib/holes.ts', startLineNumber: 3, startColumn: 1 },
          }),
        ],
      }),
    );
    expect(header()).toContain('· 1 error, 1 warning');
    await userEvent.click(screen.getAllByRole('button')[0]!);
    expect(screen.getByText('12:7')).toBeInTheDocument();
    expect(screen.getByText('lib/holes.ts:3:1')).toBeInTheDocument();
    expect(screen.getByText('holeCount').tagName).toBe('CODE');
  });

  it('should count the issues past the first eight outside the list', async () => {
    renderPart(
      settled({
        status: 'error',
        kernelIssues: Array.from({ length: 12 }, (_, index) =>
          issue({ severity: 'error', message: `Issue ${String(index)}` }),
        ),
      }),
    );
    await userEvent.click(screen.getAllByRole('button')[0]!);
    expect(screen.queryByText('Issue 8')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show 4 more' }));
    expect(screen.getByText('Issue 11')).toBeInTheDocument();
  });

  it('should name the render it could not do when the call fails', () => {
    renderPart({ toolCallId: 'evaluate-1', state: 'output-error', input: { targetFile }, errorText: 'No kernel.' });
    expect(screen.getByRole('alert')).toHaveTextContent(`render ${targetFile}: No kernel.`);
  });
});
