// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolTestModel, testOutcome } from '#routes/w.$workspace.$project/chat-message-tool-test-model.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

const enabledFeatures = vi.hoisted(() => new Set<string>());

vi.mock('#flags/use-feature.js', () => ({
  useFeature: (key: string) => enabledFeatures.has(key),
}));

vi.mock('#routes/w.$workspace.$project/chat-message-media.js', () => ({
  ChatMessageMedia({ media }: { readonly media: { readonly filename?: string } }): React.JSX.Element {
    return <span data-testid='report-card'>{media.filename}</span>;
  },
}));

vi.mock('@taucad/chat-ui/components/chat-tool-card', () => ({
  ChatToolCard({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card'>{children}</div>;
  },
  ChatToolCardHeader({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div>{children}</div>;
  },
  ChatToolCardIcon({ tone }: { readonly tone?: string }): React.JSX.Element {
    return <span data-testid='chat-tool-card-icon' data-tone={tone ?? ''} />;
  },
  ChatToolCardTitle({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div>{children}</div>;
  },
  ChatToolCardContent({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div>{children}</div>;
  },
  ChatToolCardBody({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-slot='tool-card-body'>{children}</div>;
  },
}));

vi.mock('@taucad/chat-ui/components/requirement-indicator', () => ({
  RequirementIndicator({
    failedCount,
    passedCount,
    undecidedCount = 0,
  }: {
    readonly failedCount: number;
    readonly passedCount: number;
    readonly undecidedCount?: number;
  }): React.JSX.Element {
    return (
      <span
        data-testid='requirement-indicator'
        data-failed={failedCount}
        data-passed={passedCount}
        data-undecided={undecidedCount}
      >
        {passedCount}/{passedCount + failedCount}
      </span>
    );
  },
}));

vi.mock('@taucad/chat-ui/components/chat-tool-text', () => ({
  ChatToolAction({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <span>{children}</span>;
  },
  ChatToolDescription({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <span>{children}</span>;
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

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink({
    children,
    path,
    className,
  }: {
    readonly children: React.ReactNode;
    readonly path: string;
    readonly className?: string;
  }): React.JSX.Element {
    return (
      <a data-testid='file-link' data-path={path} href={`#${path}`} className={className}>
        {children}
      </a>
    );
  },
}));

type TestModelInvocation = ToolInvocation<typeof toolName.testModel>;
type TestModelOutputAvailable = Extract<TestModelInvocation, { state: 'output-available' }>;

const buildPart = (output: TestModelOutputAvailable['output']): TestModelOutputAvailable => ({
  toolCallId: 'tc_1',
  state: 'output-available',
  input: {},
  output,
});

afterEach(() => {
  cleanup();
  enabledFeatures.clear();
});

describe('ChatMessageToolTestModel — full report', () => {
  const part = buildPart({
    passed: 1,
    total: 2,
    passes: [],
    failures: [],
    fullResult: {
      path: `attachments/${'a'.repeat(64)}.json`,
      mimeType: 'application/json',
      byteLength: 2048,
      sha256: 'b'.repeat(64),
    },
  });

  it('should hide the report outside Tau Debug', () => {
    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.queryByText('Report')).toBeNull();
  });

  it('should reveal the report card with its summary and size when opened in Tau Debug', () => {
    enabledFeatures.add('tauDebug');
    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.queryByTestId('report-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    expect(screen.getByTestId('report-card').textContent).toBe('geospec-report.json');
    expect(screen.getByText(/All 2 requirements \(1 passed, 1 failed\).*2\.0 KB/)).toBeTruthy();
  });
});

describe('ChatMessageToolTestModel — undecided requirements', () => {
  const accounting = {
    discovered: 10,
    selected: 10,
    completed: 10,
    passed: 5,
    failed: 0,
    unsupported: 0,
    inconclusive: 5,
    skipped: 0,
    notRun: 0,
    requestedFiles: ['main.geospec.ts'],
    completedFiles: ['main.geospec.ts'],
    notRunFiles: [],
    discoveryComplete: true,
    cancelled: false,
    bailed: false,
  };
  const undecided = (
    index: number,
    category: 'analysis-limit' | 'unsupported-evidence',
  ): TestModelOutputAvailable['output']['failures'][number] => ({
    id: `main.geospec.ts:undecided ${index}`,
    requirement: `undecided ${index}`,
    reason: 'The engine could not decide this claim.',
    suggestion: 'Keep the assertion and report the claim as not decided.',
    status: 'inconclusive',
    category,
    targetFile: 'main.ts',
  });
  const part = buildPart({
    passed: 5,
    total: 10,
    runStatus: 'inconclusive',
    accounting,
    passes: Array.from({ length: 5 }, (_, index) => ({
      id: `p${index}`,
      requirement: `pass ${index}`,
      targetFile: 'main.ts',
    })),
    failures: [
      undecided(1, 'analysis-limit'),
      undecided(2, 'analysis-limit'),
      undecided(3, 'analysis-limit'),
      undecided(4, 'unsupported-evidence'),
      undecided(5, 'unsupported-evidence'),
    ],
    fullResult: {
      path: `attachments/${'a'.repeat(64)}.json`,
      mimeType: 'application/json',
      byteLength: 2048,
      sha256: 'b'.repeat(64),
    },
  });

  it('should count inconclusive rows as undecided, never as failed', () => {
    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('10 requirements')).toBeTruthy();
    expect(screen.getByText('· 5 inconclusive')).toBeTruthy();
    expect(screen.getAllByText('Not decided:', { exact: false })).toHaveLength(5);
    expect(screen.queryByText('Failed:', { exact: false })).toBeNull();
  });

  it('should flag an undecided run with the warning tone, not the error tone', () => {
    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByTestId('chat-tool-card-icon').dataset['tone']).toBe('warning');
  });

  it('should name the inconclusive count in the report caption', () => {
    enabledFeatures.add('tauDebug');
    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    expect(screen.getByText(/All 10 requirements \(5 passed, 0 failed, 5 inconclusive\)/)).toBeTruthy();
  });
});

describe('ChatMessageToolTestModel — multi-line failure reasons', () => {
  it('should preserve newline-separated lines in the reason copy', () => {
    const part = buildPart({
      passed: 0,
      total: 1,
      passes: [],
      failures: [
        {
          id: 'f1',
          requirement: 'cohesion',
          reason: ['Cluster summary line', 'Second diagnostic line'].join('\n'),
          suggestion: 'Move parts together',
          targetFile: 'main.ts',
        },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    const reasonElement = screen.getByText(/Cluster summary line/);
    expect(reasonElement.textContent).toContain('Second diagnostic line');
  });
});

describe('ChatMessageToolTestModel — multi-file rendering', () => {
  it('should render a per-file section for every file in the failures map', () => {
    const part = buildPart({
      passed: 1,
      total: 4,
      passes: [{ id: 'p1', requirement: 'main pass', targetFile: 'main.scad' }],
      failures: [
        {
          id: 'f1',
          requirement: 'main width = 100mm',
          reason: 'Width is 80mm',
          suggestion: 'Increase width',
          targetFile: 'main.scad',
        },
        {
          id: 'f2',
          requirement: 'lib bracket is single solid',
          reason: 'Got 2 components',
          suggestion: 'Union the parts',
          targetFile: 'lib/bracket.scad',
        },
        {
          id: 'f3',
          requirement: 'lib bracket is watertight',
          reason: 'Open boundary',
          suggestion: 'Close the boundary',
          targetFile: 'lib/bracket.scad',
        },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    // Both target file paths are rendered as section headings
    expect(screen.getByText('main.scad')).toBeTruthy();
    expect(screen.getByText('lib/bracket.scad')).toBeTruthy();

    // Each requirement appears once
    expect(screen.getByText(/main width = 100mm/)).toBeTruthy();
    expect(screen.getByText(/lib bracket is single solid/)).toBeTruthy();
    expect(screen.getByText(/lib bracket is watertight/)).toBeTruthy();
  });

  it('should group passes by targetFile when all tests pass', () => {
    const part = buildPart({
      passed: 3,
      total: 3,
      passes: [
        { id: 'p1', requirement: 'main pass 1', targetFile: 'main.scad' },
        { id: 'p2', requirement: 'main pass 2', targetFile: 'main.scad' },
        { id: 'p3', requirement: 'lib pass 1', targetFile: 'lib/bracket.scad' },
      ],
      failures: [],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    // Both file headings appear
    expect(screen.getByText('main.scad')).toBeTruthy();
    expect(screen.getByText('lib/bracket.scad')).toBeTruthy();
    expect(screen.getByText(/main pass 1/)).toBeTruthy();
    expect(screen.getByText(/main pass 2/)).toBeTruthy();
    expect(screen.getByText(/lib pass 1/)).toBeTruthy();
  });

  it('should say every requirement passed, and keep the file indicators inside their groups', () => {
    const part = buildPart({
      passed: 3,
      total: 3,
      passes: [
        { id: 'p1', requirement: 'main pass 1', targetFile: 'main.scad' },
        { id: 'p2', requirement: 'main pass 2', targetFile: 'main.scad' },
        { id: 'p3', requirement: 'lib pass 1', targetFile: 'lib/bracket.scad' },
      ],
      failures: [],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('Passed all 3 requirements')).toBeTruthy();
    const indicators = screen.queryAllByTestId('requirement-indicator');
    expect(indicators.length).toBeGreaterThan(0);
    for (const indicator of indicators) {
      expect(indicator.closest('[data-target-file]')).not.toBeNull();
    }
  });

  it('should say how many of how many failed, with the error tone', () => {
    const part = buildPart({
      passed: 9,
      total: 10,
      passes: Array.from({ length: 9 }, (_, index) => ({
        id: `p${index + 1}`,
        requirement: `main pass ${index + 1}`,
        targetFile: 'main.scad',
      })),
      failures: [
        {
          id: 'f1',
          requirement: 'main width = 100mm',
          reason: 'Width is 80mm',
          suggestion: 'Increase width',
          targetFile: 'main.scad',
        },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('1 of 10 requirements failed')).toBeTruthy();
    expect(screen.getByTestId('chat-tool-card-icon').dataset['tone']).toBe('error');
  });

  /* The e2e specs find the row by the phrase as one element's whole text, and the headline never cuts it. */
  it('should keep the phrase whole in one element and its details after it, with no list of its own height', () => {
    const part = buildPart({
      passed: 1,
      total: 3,
      passes: [{ id: 'p1', requirement: 'is closed', targetFile: 'main.scad' }],
      failures: [
        {
          id: 'f1',
          requirement: 'width = 100mm',
          reason: 'Width is 80mm',
          suggestion: '',
          targetFile: 'main.scad',
        },
        {
          id: 'f2',
          requirement: 'height = 10mm',
          reason: 'Could not decide.',
          suggestion: '',
          targetFile: 'main.scad',
          status: 'inconclusive',
        },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    const phrase = screen.getByText('1 of 3 requirements failed');
    expect(phrase.dataset['slot']).toBe('tool-headline-verb');
    expect(phrase.parentElement).toHaveTextContent('1 of 3 requirements failed · 1 inconclusive');
    expect(document.querySelector('[data-slot="tool-card-body"] .max-h-80')).toBeNull();
  });

  it('should NOT apply the error icon tone when every requirement passes', () => {
    const part = buildPart({
      passed: 2,
      total: 2,
      passes: [
        { id: 'p1', requirement: 'main pass 1', targetFile: 'main.scad' },
        { id: 'p2', requirement: 'main pass 2', targetFile: 'main.scad' },
      ],
      failures: [],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    const icon = screen.getByTestId('chat-tool-card-icon');
    expect(icon.dataset['tone']).toBe('');
  });

  it('should singularise the requirement noun when a single requirement passes', () => {
    const part = buildPart({
      passed: 1,
      total: 1,
      passes: [{ id: 'p1', requirement: 'main pass 1', targetFile: 'main.scad' }],
      failures: [],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText(/1 requirement(?!s)/)).toBeTruthy();
  });

  it('keeps the file heading truncation chain intact when targetFile is extremely long', () => {
    const longTargetFile =
      'apps/ui/app/routes/w.$workspace.$project/very/deeply/nested/folder/structure/with-an-intentionally-long-filename-to-prove-truncation.scad';
    const failure = (id: string, targetFile: string) => ({
      id,
      requirement: `${id} coverage`,
      reason: 'r',
      suggestion: 's',
      targetFile,
    });
    const part = buildPart({
      passed: 0,
      total: 2,
      passes: [],
      failures: [failure('f1', longTargetFile), failure('f2', 'main.scad')],
    });

    const { container } = render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    const groupWrapper = container.querySelector(`[data-target-file="${longTargetFile}"]`);
    expect(groupWrapper).toHaveClass('min-w-0');
    const headerRow = groupWrapper!.firstElementChild;
    expect(headerRow).toHaveClass('flex');
    expect(headerRow).toHaveClass('min-w-0');

    const fileLink = within(groupWrapper as HTMLElement).getByTestId('file-link');
    expect(fileLink.className).toContain('min-w-0');
    expect(fileLink.className).toContain('truncate');
  });

  it('should name and link the file when the run tested only one, leaving its tally to the header', () => {
    const part = buildPart({
      passed: 0,
      total: 1,
      passes: [],
      failures: [{ id: 'f1', requirement: 'width', reason: 'r', suggestion: 's', targetFile: 'main.scad' }],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByTestId('file-link').dataset['path']).toBe('main.scad');
    expect(screen.queryByTestId('requirement-indicator')).toBeNull();
  });

  it('should attribute each failure to its own file group (no cross-file leakage)', () => {
    const part = buildPart({
      passed: 0,
      total: 2,
      passes: [],
      failures: [
        {
          id: 'f1',
          requirement: 'main-only check',
          reason: 'r',
          suggestion: 's',
          targetFile: 'main.scad',
        },
        {
          id: 'f2',
          requirement: 'lib-only check',
          reason: 'r',
          suggestion: 's',
          targetFile: 'lib/bracket.scad',
        },
      ],
    });

    const { container } = render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    // Locate per-file group sections by data attribute
    const mainSection = container.querySelector('[data-target-file="main.scad"]');
    const libSection = container.querySelector('[data-target-file="lib/bracket.scad"]');
    expect(mainSection).toBeTruthy();
    expect(libSection).toBeTruthy();

    // Main-only check must be inside main section, NOT lib section, and vice versa
    expect(within(mainSection as HTMLElement).queryByText(/main-only check/)).toBeTruthy();
    expect(within(mainSection as HTMLElement).queryByText(/lib-only check/)).toBeNull();
    expect(within(libSection as HTMLElement).queryByText(/lib-only check/)).toBeTruthy();
    expect(within(libSection as HTMLElement).queryByText(/main-only check/)).toBeNull();
  });
});

describe('ChatMessageToolTestModel — rows', () => {
  it('should number rows on across files, failures before passes', () => {
    const part = buildPart({
      passed: 1,
      total: 3,
      passes: [{ id: 'p1', requirement: 'lib pass', targetFile: 'lib.scad' }],
      failures: [
        { id: 'f1', requirement: 'main fail', reason: 'r', suggestion: 's', targetFile: 'main.scad' },
        { id: 'f2', requirement: 'lib fail', reason: 'r', suggestion: 's', targetFile: 'lib.scad' },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('main fail').closest('[data-undecided]')?.textContent).toMatch(/^Failed: 1\. main fail/);
    expect(screen.getByText('lib fail').closest('[data-undecided]')?.textContent).toMatch(/^Failed: 2\. lib fail/);
    fireEvent.click(screen.getByRole('button', { name: '1 passed' }));
    expect(screen.getByText('lib pass').parentElement?.textContent).toMatch(/^Passed: 3\. lib pass/);
  });

  it('should fold passes beside a failure on their count', () => {
    const part = buildPart({
      passed: 1,
      total: 2,
      passes: [{ id: 'p1', requirement: 'quiet pass', targetFile: 'main.scad' }],
      failures: [{ id: 'f1', requirement: 'loud fail', reason: 'r', suggestion: 's', targetFile: 'main.scad' }],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.queryByText('quiet pass')).toBeNull();
    expect(screen.getByRole('button', { name: '1 passed' })).toBeTruthy();
  });

  it('should set backticked words in the reason and suggestion as code', () => {
    const part = buildPart({
      passed: 0,
      total: 1,
      passes: [],
      failures: [
        {
          id: 'f1',
          requirement: 'width',
          reason: 'Measured `width` is 80 mm.',
          suggestion: 'Raise `holeCount`.',
          targetFile: 'main.scad',
        },
      ],
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('width', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('holeCount').tagName).toBe('CODE');
  });

  it('should say what the inline result left out', () => {
    const part = buildPart({
      passed: 1,
      total: 20,
      passes: [{ id: 'p1', requirement: 'shown pass', targetFile: 'main.scad' }],
      failures: [{ id: 'f1', requirement: 'shown fail', reason: 'r', suggestion: 's', targetFile: 'main.scad' }],
      omittedFailures: 3,
      omittedPasses: 15,
    });

    render(<ChatMessageToolTestModel part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByText('and 3 more did not pass, 15 more passed')).toBeTruthy();
  });

  it('should name the file it could not test when the call fails', () => {
    render(
      <ChatMessageToolTestModel
        part={admittedForTest({
          toolCallId: 'tc_1',
          state: 'output-error',
          input: { files: ['main.geospec.ts'] },
          errorText: 'boom',
        })}
      />,
    );

    expect(screen.getByTestId('chat-tool-error').dataset['action']).toBe('test main.geospec.ts');
  });
});

describe('testOutcome', () => {
  it('should say no tests ran when there were none', () => {
    expect(testOutcome({ passed: 0, total: 0, passes: [], failures: [] }).phrase).toBe('No tests ran');
  });

  it('should say the passing singular plainly', () => {
    expect(
      testOutcome({ passed: 1, total: 1, passes: [{ id: 'p', requirement: 'r', targetFile: 'm' }], failures: [] })
        .phrase,
    ).toBe('Passed 1 requirement');
  });
});
