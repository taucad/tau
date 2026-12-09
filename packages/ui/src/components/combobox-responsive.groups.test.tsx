import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxGroup, ComboBoxView } from '#components/combobox-responsive.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  // Vaul reads the media query when a drawer opens; jsdom has none.
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Two levels under Effort: the levels, and a deeper view of more levels (depth 2). */
const deeperView: ComboBoxView = {
  key: 'experimental',
  title: 'Experimental',
  groups: [{ key: 'experimental-levels', rows: [{ value: 'max', title: 'Max' }] }],
};

const effortView: ComboBoxView = {
  key: 'effort',
  title: 'Effort',
  groups: [
    {
      key: 'levels',
      rows: [
        { value: 'low', title: 'Low' },
        { value: 'medium', title: 'Medium', badge: { text: 'Recommended' } },
        { value: 'high', title: 'High', badge: { text: 'Slower', tone: 'warning' } },
        { value: 'more-levels', title: 'More levels', trailing: { kind: 'chevron', view: deeperView } },
      ],
      footnote: 'Higher effort thinks longer.',
    },
  ],
};

/** The model picker's shape (A9): models with descriptions, an Effort row with a value and a view, More models. */
const modelGroups: readonly ComboBoxGroup[] = [
  {
    key: 'models',
    label: 'Models',
    rows: [
      { value: 'sonnet', title: 'Sonnet', description: 'Fast and capable' },
      {
        value: 'opus',
        title: 'Opus',
        description: 'Most capable',
        trailing: {
          kind: 'action',
          label: 'Opus actions',
          items: [{ key: 'opus-actions', rows: [{ value: 'opus-pin', title: 'Pin' }] }],
        },
      },
    ],
  },
  {
    key: 'effort-group',
    rows: [
      {
        value: 'effort-row',
        title: 'Effort',
        trailing: { kind: 'value', text: 'Medium', badge: { text: 'Recommended' }, view: effortView },
      },
    ],
  },
];

function ModelPicker({
  onSelect,
  groups = modelGroups,
}: {
  readonly onSelect: (value: string) => void;
  readonly groups?: readonly ComboBoxGroup[];
}): React.JSX.Element {
  return (
    <ComboBoxResponsive
      title='Select model'
      description='Choose the model.'
      groups={groups}
      value='sonnet'
      onSelect={onSelect}
    >
      <button type='button'>Model</button>
    </ComboBoxResponsive>
  );
}

describe.each([
  ['a wide screen', false],
  ['a phone', true],
] as const)('ComboBoxResponsive rich rows on %s', (_name, isMobile) => {
  const open = async (groups?: readonly ComboBoxGroup[]) => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(value: string) => void>();
    render(
      <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
        <ModelPicker onSelect={onSelect} groups={groups} />
      </ResponsiveSurfaceProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Model' }));
    await screen.findByRole('dialog');
    /* A phone's drawer reads its drag transform on every press, which jsdom does not compute: tap as clicks. */
    const click = async (element: HTMLElement): Promise<void> => {
      if (isMobile) {
        fireEvent.click(element);
        return;
      }
      await user.click(element);
    };
    return { onSelect, click };
  };

  it('should draw a group per card with its label, and each row with its description, badge and trailing slot', async () => {
    await open();
    expect(screen.getByText('Models')).toBeInTheDocument();
    const sonnet = screen.getByRole('option', { name: /Sonnet/u });
    expect(within(sonnet).getByText('Fast and capable')).toHaveAttribute('data-slot', 'combobox-row-description');
    // The selected row draws the check, not a fill.
    expect(sonnet.querySelector('[data-slot=combobox-row-check]')).not.toBeNull();
    expect(screen.getByRole('option', { name: /Opus/u }).querySelector('[data-slot=combobox-row-check]')).toBeNull();
    // The value's badge sits before the full value (OP81), and the row opens its view.
    const effort = screen.getByRole('option', { name: /Effort/u });
    const value = effort.querySelector('[data-slot=combobox-row-value]');
    expect(value).toMatchTextContent(/^RecommendedMedium$/u);
    expect(effort).toHaveAttribute('aria-haspopup', 'true');
  });

  it('should push a chevron row view in the same surface, two levels deep, and step back with Back', async () => {
    const { click, onSelect } = await open();
    await click(screen.getByRole('option', { name: /Effort/u }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('option', { name: /Medium/u })).toHaveTextContent('Recommended');
    expect(screen.getByText('Higher effort thinks longer.')).toHaveAttribute('data-slot', 'combobox-group-footnote');
    expect(onSelect).not.toHaveBeenCalled();

    await click(screen.getByRole('option', { name: /More levels/u }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'Max' })).toBeInTheDocument();

    const backToEffort = isMobile
      ? screen.getByRole('button', { name: 'Back to Effort' })
      : screen.getByRole('option', { name: 'Back to Effort' });
    await click(backToEffort);
    expect(screen.getByRole('option', { name: /Low/u })).toBeInTheDocument();

    await click(screen.getByRole('option', { name: 'Low' }));
    expect(onSelect).toHaveBeenCalledWith('low');
  });

  it('should open a row action view from its ⋯ without choosing the row', async () => {
    const { click, onSelect } = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Opus actions' }));
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Pin' })).toBeInTheDocument();
    });
    await click(screen.getByRole('option', { name: 'Pin' }));
    expect(onSelect).toHaveBeenCalledWith('opus-pin');
  });

  it('should not count a row that only opens a view toward the search threshold (OP91)', async () => {
    const options = Array.from({ length: 8 }, (_, index) => ({ value: `option-${index}`, title: `Option ${index}` }));
    await open([
      {
        key: 'options',
        rows: [
          ...options,
          {
            value: 'more',
            title: 'More',
            trailing: { kind: 'chevron', view: { key: 'empty', title: 'More', groups: [] } },
          },
        ],
      },
    ]);
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('should list a view rows in a search under its title, and never the row that opens it', async () => {
    const options = Array.from({ length: 8 }, (_, index) => ({ value: `option-${index}`, title: `Option ${index}` }));
    await open([
      {
        key: 'options',
        rows: [...options, { value: 'effort', title: 'Effort', trailing: { kind: 'chevron', view: effortView } }],
      },
    ]);
    const magnifier = screen.queryByRole('button', { name: 'Search' });
    if (isMobile && magnifier) {
      fireEvent.click(magnifier);
    }
    const field = screen.getByRole('combobox');
    act(() => {
      field.focus();
    });
    fireEvent.change(field, { target: { value: 'Medium' } });
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Medium/u })).toBeInTheDocument();
    });
    expect(screen.getByRole('group', { name: 'Effort' })).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'Effort' } });
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /^Effort/u })).not.toBeInTheDocument();
    });
  });
});
