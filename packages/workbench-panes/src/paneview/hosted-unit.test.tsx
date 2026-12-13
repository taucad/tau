import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { WorkbenchPanesHost, WorkbenchUnit } from '#host/workbench-host.jsx';
import { HostedUnitPane, unitFolder, unitName } from '#paneview/hosted-unit.jsx';
import type { HostedUnitRequest } from '#paneview/hosted-unit.jsx';
import { PaneHeaderSlot, PaneHeaderSlots } from '#paneview/pane-header-slots.jsx';

type Row = { value: string; title: string; description?: string; leading?: { icon: ReactNode } };

vi.mock('@taucad/ui/components/combobox-responsive', () => ({
  /* The Models page as a list of its rows, each a button; the selected row is marked as the list's value. */
  ComboBoxResponsive: ({
    children,
    title,
    groups,
    value,
    onSelect,
  }: {
    children: ReactNode;
    title: string;
    groups: Array<{ rows: Row[] }>;
    value?: string;
    onSelect: (value: string) => void;
  }): ReactNode => (
    <>
      {children}
      <ul aria-label={title}>
        {groups
          .flatMap(({ rows }) => rows)
          .map((row) => (
            <li key={row.value} aria-current={row.value === value || undefined}>
              <button
                type='button'
                onClick={() => {
                  onSelect(row.value);
                }}
              >
                {row.leading?.icon}
                {row.title}
              </button>
              <span>{row.description}</span>
            </li>
          ))}
      </ul>
    </>
  ),
}));

const unit = (entryPath: string): WorkbenchUnit => ({ entryPath, graphicsRef: undefined });
const twoUnits = [unit('main.ts'), unit('parts/bracket.ts')];

function renderPane({
  units = twoUnits,
  stage,
  request,
}: {
  readonly units?: readonly WorkbenchUnit[];
  readonly stage?: string;
  readonly request?: HostedUnitRequest;
} = {}): { rerender: (next: { stage?: string; request?: HostedUnitRequest }) => void } {
  const tree = (props: { stage?: string; request?: HostedUnitRequest }): React.JSX.Element => {
    const host: WorkbenchPanesHost = {
      useUnits: () => units,
      useStageEntryPath: () => props.stage,
      renderUnitIcon: (entryPath) => <span data-testid='unit-icon'>{entryPath}</span>,
    };
    return (
      <WorkbenchPanesHostProvider value={host}>
        <PaneHeaderSlots>
          <header data-testid='host-header'>
            <PaneHeaderSlot name='title'>
              <h2>Model tree</h2>
            </PaneHeaderSlot>
          </header>
          <HostedUnitPane units={units} description='Choose the model whose parts to show.' request={props.request}>
            {({ entryPath }) => <p data-testid='shown'>{entryPath}</p>}
          </HostedUnitPane>
        </PaneHeaderSlots>
      </WorkbenchPanesHostProvider>
    );
  };
  const { rerender } = render(tree({ stage, request }));
  return {
    rerender: (next) => {
      rerender(tree(next));
    },
  };
}

describe('HostedUnitPane', () => {
  it('should keep the pane title and show the one model when there is one', () => {
    renderPane({ units: [unit('main.ts')] });

    expect(within(screen.getByTestId('host-header')).getByRole('heading', { name: 'Model tree' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Model: /u })).not.toBeInTheDocument();
    expect(screen.getByTestId('shown')).toHaveTextContent('main.ts');
  });

  it('should show the model on screen and name it in the title pill with its file icon', () => {
    renderPane({ stage: 'parts/bracket.ts' });

    const pill = within(screen.getByTestId('host-header')).getByRole('button', { name: 'Model: parts/bracket.ts' });
    expect(pill).toHaveTextContent('bracket.ts');
    expect(within(pill).getByTestId('unit-icon')).toBeInTheDocument();
    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');
  });

  it('should list every model with its name, folder and a check on the shown one', () => {
    renderPane();

    const page = screen.getByRole('list', { name: 'Models' });
    const rows = within(page).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'main.tsmain.tsProject root',
      'parts/bracket.tsbracket.tsparts',
    ]);
    expect(rows[0]).toHaveAttribute('aria-current', 'true');
  });

  it('should keep a picked model until the stage shows another view', () => {
    const { rerender } = renderPane({ stage: 'main.ts' });

    fireEvent.click(screen.getByRole('button', { name: /bracket\.ts$/u }));
    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');

    rerender({ stage: 'main.ts' });
    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');

    rerender({ stage: undefined });
    expect(screen.getByTestId('shown')).toHaveTextContent('main.ts');
  });

  it('should show the model a request names', () => {
    const { rerender } = renderPane({ stage: 'main.ts' });

    rerender({ stage: 'main.ts', request: { entryPath: 'parts/bracket.ts' } });

    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');
  });

  it('should show the model a request names when the pane mounts with it', () => {
    renderPane({ stage: 'main.ts', request: { entryPath: 'parts/bracket.ts' } });

    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');
  });

  it('should end a pick at the first stage change, so returning to its view shows that view’s model', () => {
    const { rerender } = renderPane({
      units: [...twoUnits, unit('parts/lid.ts')],
      stage: 'main.ts',
    });
    fireEvent.click(screen.getByRole('button', { name: /bracket\.ts$/u }));
    expect(screen.getByTestId('shown')).toHaveTextContent('parts/bracket.ts');

    rerender({ stage: 'parts/lid.ts' });
    expect(screen.getByTestId('shown')).toHaveTextContent('parts/lid.ts');

    rerender({ stage: 'main.ts' });
    expect(screen.getByTestId('shown')).toHaveTextContent('main.ts');
  });
});

describe('unitName and unitFolder', () => {
  it('should split an entry into its file name and folder', () => {
    expect(unitName('a/b/c.ts')).toBe('c.ts');
    expect(unitFolder('a/b/c.ts')).toBe('a/b');
    expect(unitFolder('c.ts')).toBe('Project root');
  });
});
