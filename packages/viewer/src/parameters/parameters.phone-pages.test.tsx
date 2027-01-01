import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RJSFSchema } from '@rjsf/utils';
import type { ParameterManifest } from '@taucad/parameters';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import type { ParameterCommit, ParameterLevel } from '#parameters/rjsf-context.js';
import { Parameters } from '#parameters/parameters.jsx';

/*
 * Every schema form on a phone inside a drawer lays out as drawer pages, whatever the schema's shape: the page's plain
 * fields are rows of an unlabelled card, each top-level group (object, array, union, choice) is a labelled section with
 * its fields open, and a group inside a section is a row that pushes its own page, laid out the same way, to any depth.
 * No disclosure is ever drawn. The matrix covers the shapes Tau's kernels and export routes emit.
 */

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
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

const emptyManifest = {
  bindings: {},
  bindingDeclarations: {},
  provenance: {},
} as unknown as ParameterManifest;

function PhoneDrawer({
  schema,
  defaults = {},
  parameters = {},
  manifest = emptyManifest,
  commit,
}: {
  readonly schema: RJSFSchema;
  readonly defaults?: Record<string, unknown>;
  readonly parameters?: Record<string, unknown>;
  readonly manifest?: ParameterManifest;
  readonly commit?: ParameterCommit;
}): React.JSX.Element {
  const pages = usePushPageHostState();
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <PushPageHostProvider value={pages.host}>
        <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
          <TooltipProvider>
            <Parameters
              parameters={parameters}
              defaultParameters={defaults}
              jsonSchema={schema}
              units={{ length: { displaySymbol: 'mm' } }}
              parameterManifest={manifest}
              parameterEdit={commit === undefined ? { kind: 'transient' } : { kind: 'authoritative', commit }}
              hasFieldPages
              enableSearch={false}
              onParametersChange={vi.fn()}
            />
          </TooltipProvider>
          <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
        </div>
      </PushPageHostProvider>
    </ResponsiveSurfaceProvider>
  );
}

const pushedPage = (title: string): HTMLElement => screen.getByRole('region', { name: title });
const section = (container: HTMLElement, title: string): HTMLElement =>
  within(container).getByRole('region', { name: title });
const field = (container: HTMLElement, name: string): HTMLElement =>
  within(container).getByRole('group', { name: `Parameter: ${name}` });
const pushRow = (container: HTMLElement, title: RegExp): HTMLElement => {
  const row = within(container).getByRole('button', { name: title });
  expect(row).toHaveAttribute('aria-haspopup', 'dialog');
  return row;
};

const expectNoDisclosure = (): void => {
  expect(document.querySelector('[data-slot=parameter-group]')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Group: /u })).toBeNull();
};

describe('Parameters on a phone: drawer pages for every schema shape', () => {
  it('keeps a flat schema (KCL, JSCAD, Manifold) as one unlabelled card of rows', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            width: { type: 'number', default: 20 },
            height: { type: 'number', default: 10 },
            rounded: { type: 'boolean', default: true },
            label: { type: 'string', default: 'Tau' },
            finish: {
              type: 'string',
              enum: ['matte', 'gloss'],
              default: 'matte',
            },
          },
        }}
        defaults={{
          width: 20,
          height: 10,
          rounded: true,
          label: 'Tau',
          finish: 'matte',
        }}
      />,
    );
    expectNoDisclosure();
    const cards = document.querySelectorAll('[data-slot=parameter-page-card]');
    expect(cards).toHaveLength(1);
    for (const name of ['Width', 'Height', 'Rounded', 'Label', 'Finish']) {
      expect(cards[0]!.contains(field(document.body, name))).toBe(true);
    }
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('opens OpenSCAD Customizer groups as sections, with labelled dropdowns as rows and vectors as value rows', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            Dimensions: {
              type: 'object',
              properties: {
                height: { type: 'number', default: 50 },
                width: { type: 'number', default: 25 },
              },
            },
            Options: {
              type: 'object',
              properties: {
                quality: {
                  type: 'number',
                  oneOf: [
                    { const: 10, title: 'Low' },
                    { const: 20, title: 'Medium' },
                  ],
                  default: 20,
                },
                size: { type: 'number', enum: [10, 20, 30], default: 20 },
              },
            },
            Vectors: {
              type: 'object',
              properties: {
                position: {
                  type: 'array',
                  items: { type: 'number' },
                  default: [10, 20],
                },
              },
            },
          },
        }}
        defaults={{
          Dimensions: { height: 50, width: 25 },
          Options: { quality: 20, size: 20 },
          Vectors: { position: [10, 20] },
        }}
      />,
    );
    expectNoDisclosure();
    expect(field(section(document.body, 'Dimensions'), 'Height')).toBeInTheDocument();
    const options = section(document.body, 'Options');
    // A choice of constants is one select row, never a group to push.
    expect(within(options).getByRole('button', { name: 'Select for Quality' })).toHaveTextContent('Medium');
    expect(within(options).getByRole('button', { name: 'Select for Size' })).toHaveTextContent('20');
    // A vector inside a section is a row showing its values, pushing its items.
    const position = pushRow(section(document.body, 'Vectors'), /^Position/u);
    expect(position).toHaveTextContent('10, 20');
    fireEvent.click(position);
    expect(
      within(pushedPage('Position')).getAllByRole('group', {
        name: /^Parameter: /u,
      }),
    ).toHaveLength(2);
  });

  it('interleaves root fields and groups in schema order, and recurses four levels deep (replicad nested params)', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            name: { type: 'string', default: 'Box' },
            body: {
              type: 'object',
              properties: {
                width: { type: 'number', default: 10 },
                lid: {
                  type: 'object',
                  properties: {
                    thickness: { type: 'number', default: 2 },
                    hinge: {
                      type: 'object',
                      properties: {
                        pin: { type: 'number', default: 3 },
                        detent: {
                          type: 'object',
                          properties: { force: { type: 'number', default: 1 } },
                        },
                      },
                    },
                  },
                },
              },
            },
            scale: { type: 'number', default: 1 },
          },
        }}
        defaults={{
          name: 'Box',
          body: {
            width: 10,
            lid: { thickness: 2, hinge: { pin: 3, detent: { force: 1 } } },
          },
          scale: 1,
        }}
      />,
    );
    expectNoDisclosure();
    const page = document.querySelector('[data-slot=parameter-page]')!;
    const kinds = [...page.children].map((child) =>
      child.matches('[data-slot=parameter-page-card]')
        ? 'card'
        : child.querySelector('[data-slot=parameter-section]') === null
          ? 'other'
          : 'section',
    );
    expect(kinds).toEqual(['card', 'section', 'card']);

    const body = section(document.body, 'Body');
    expect(field(body, 'Width')).toBeInTheDocument();
    fireEvent.click(pushRow(body, /^Lid/u));
    const lid = pushedPage('Lid');
    expect(field(lid, 'Thickness')).toBeInTheDocument();
    const hinge = section(lid, 'Hinge');
    expect(field(hinge, 'Pin')).toBeInTheDocument();
    fireEvent.click(pushRow(hinge, /^Detent/u));
    expect(field(pushedPage('Detent'), 'Force')).toBeInTheDocument();
    expectNoDisclosure();
  });

  it('shows a top-level array of objects as a section of item rows that push, with Add under it', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            holes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number', default: 0 },
                  diameter: { type: 'number', default: 3 },
                },
              },
              default: [
                { x: 0, diameter: 3 },
                { x: 10, diameter: 4 },
              ],
            },
          },
        }}
        defaults={{
          holes: [
            { x: 0, diameter: 3 },
            { x: 10, diameter: 4 },
          ],
        }}
      />,
    );
    expectNoDisclosure();
    const holes = section(document.body, 'Holes');
    expect(within(holes).getByRole('button', { name: /^Add item/u })).toBeInTheDocument();
    const items = within(holes)
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-haspopup') === 'dialog');
    expect(items).toHaveLength(2);
    fireEvent.click(items[1]!);
    const opened = screen.getAllByRole('region').at(-1)!;
    expect(within(opened).getByRole('group', { name: 'Parameter: Diameter' })).toBeInTheDocument();
  });

  it('opens a top-level discriminated union as a section and pushes a nested one (export and kernel option schemas)', () => {
    const shape: RJSFSchema = {
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: { const: 'circle' },
            radius: { type: 'number', default: 5 },
          },
          required: ['kind'],
        },
        {
          type: 'object',
          properties: {
            kind: { const: 'square' },
            side: { type: 'number', default: 5 },
          },
          required: ['kind'],
        },
      ],
    };
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            profile: { title: 'Profile', ...shape },
            extras: {
              type: 'object',
              properties: { cap: { title: 'Cap', ...shape } },
            },
          },
        }}
        defaults={{
          profile: { kind: 'circle', radius: 5 },
          extras: { cap: { kind: 'square', side: 5 } },
        }}
      />,
    );
    expectNoDisclosure();
    const profile = section(document.body, 'Profile');
    expect(field(profile, 'Radius')).toBeInTheDocument();
    fireEvent.click(pushRow(section(document.body, 'Extras'), /^Cap/u));
    expect(field(pushedPage('Cap'), 'Side')).toBeInTheDocument();
  });

  it('resolves $ref groups and opens a oneOf between schemas as a section with its Type row', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          definitions: {
            margin: {
              type: 'object',
              properties: { top: { type: 'number', default: 1 } },
            },
          },
          properties: {
            margin: { $ref: '#/definitions/margin', title: 'Margin' },
            quality: {
              title: 'Quality',
              oneOf: [
                {
                  title: 'Preset',
                  type: 'object',
                  properties: {
                    preset: { type: 'string', enum: ['low', 'high'] },
                  },
                },
                {
                  title: 'Explicit',
                  type: 'object',
                  properties: { tolerance: { type: 'number' } },
                },
              ],
            },
          },
        }}
        defaults={{ margin: { top: 1 } }}
      />,
    );
    expectNoDisclosure();
    expect(field(section(document.body, 'Margin'), 'Top')).toBeInTheDocument();
    const quality = section(document.body, 'Quality');
    expect(within(quality).getByText('Type')).toBeInTheDocument();
    expect(within(quality).getByRole('button', { name: 'Select for Preset' })).toBeInTheDocument();
  });

  /* The row anatomy (Mobile UI Policy, Rule 5): the description sits directly under its name, in the name's column
   * (`RowLabel`, the label every drawer row draws), and the control is centred on that column at the row's end. */
  const describedSchema: RJSFSchema = {
    type: 'object',
    properties: {
      binary: { type: 'boolean', title: 'Binary', description: 'Binary STL format', default: true },
      up: { type: 'string', title: 'Up', description: 'Output convention', enum: ['z-up', 'y-up'], default: 'z-up' },
      tolerance: { type: 'number', title: 'Tolerance', description: 'Linear deflection', default: 1 },
      scale: { type: 'number', title: 'Scale', default: 1 },
    },
  };
  const describedDefaults = { binary: true, up: 'z-up', tolerance: 1, scale: 1 };
  const rowOf = (name: string): HTMLElement => field(document.body, name).closest('[data-slot=parameter-field]')!;

  it('stacks a field description directly under its name, inside the row line the control is centred on', () => {
    render(<PhoneDrawer schema={describedSchema} defaults={describedDefaults} />);
    for (const [name, description] of [
      ['Binary', 'Binary STL format'],
      ['Up', 'Output convention'],
      ['Tolerance', 'Linear deflection'],
    ] as const) {
      const row = rowOf(name);
      const label = row.querySelector('[data-slot=row-label]')!;
      const line = label.parentElement!;
      // One text column holds the name and, directly after it, the description.
      expect(label.querySelector('[data-slot=row-label-title]')).toContainElement(field(row, name));
      expect(label.querySelector('[data-slot=row-label-title]')!.nextElementSibling).toBe(
        within(row).getByText(description),
      );
      expect(within(row).getByText(description)).toHaveAttribute('data-slot', 'row-label-description');
      // The line holds only that column and the control, centred; nothing of the row hangs under it.
      expect(line).toHaveClass('flex', 'items-center');
      expect(line.childElementCount).toBe(2);
      expect(row.childElementCount).toBe(1);
      // A described row takes the described drawer row's padding, so its two lines sit clear of the hairlines.
      expect(row).toHaveClass('max-md:py-2.5');
    }
    // A row with no description keeps the 44px row's padding.
    expect(rowOf('Scale')).toHaveClass('max-md:py-1');
    expect(rowOf('Scale')).not.toHaveClass('max-md:py-2.5');
    expect(rowOf('Scale').querySelector('[data-slot=row-label-description]')).toBeNull();
  });

  it('gives the text the row beside a switch or a select value, and keeps the 40/60 split beside a field', () => {
    render(<PhoneDrawer schema={describedSchema} defaults={describedDefaults} />);
    for (const name of ['Binary', 'Up']) {
      const label = rowOf(name).querySelector('[data-slot=row-label]')!;
      expect(label).toHaveClass('flex-1');
      expect(label.nextElementSibling).toHaveClass('flex-none', 'max-w-[60%]');
    }
    const label = rowOf('Tolerance').querySelector('[data-slot=row-label]')!;
    expect(label).toHaveClass('shrink-0', '@[240px]/parameter:w-[40%]');
    expect(label.nextElementSibling).toHaveClass('flex-1');
    // The switch line reaches over the row's own padding, so the switch's target is the row's full height.
    expect(rowOf('Binary').querySelector('[data-switch-row]')).toHaveClass('max-md:-my-2.5', 'max-md:py-2.5');
  });

  it("draws a union's and a choice's own select as the first row of its card, the whole row its target", () => {
    const shape: RJSFSchema = {
      oneOf: [
        {
          type: 'object',
          properties: { kind: { const: 'preset' }, level: { type: 'string', default: 'high' } },
          required: ['kind'],
        },
        {
          type: 'object',
          properties: { kind: { const: 'custom' }, tolerance: { type: 'number', default: 1 } },
          required: ['kind'],
        },
      ],
    };
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            tessellation: { title: 'Tessellation', description: 'Mesh quality', ...shape },
            quality: {
              title: 'Quality',
              oneOf: [
                { title: 'Preset', type: 'object', properties: { preset: { type: 'string', enum: ['low', 'high'] } } },
                { title: 'Explicit', type: 'object', properties: { tolerance: { type: 'number' } } },
              ],
            },
          },
        }}
        defaults={{ tessellation: { kind: 'preset', level: 'high' } }}
      />,
    );
    for (const [title, name] of [
      ['Tessellation', 'Kind'],
      ['Quality', 'Type'],
    ] as const) {
      const card = section(document.body, title).querySelector('[data-slot=parameter-section-card]')!;
      const row = card.querySelector('[data-slot=parameter-choice-row]')!;
      // The select is the row: a full-width button naming the choice, with the value at its end.
      expect(row.tagName).toBe('BUTTON');
      expect(row).toHaveClass('w-full', 'max-md:min-h-touch-row', 'max-md:px-4');
      expect(within(row as HTMLElement).getByText(name)).toBeInTheDocument();
      // No grid joins a name to a select, so the rows after it stack as rows and draw their own hairline.
      expect(card).not.toHaveClass('grid');
      const rows = [...card.querySelectorAll('[data-slot=parameter-choice-row], [data-slot=parameter-field]')];
      expect(rows[0]).toBe(row);
      const next = rows[1]!;
      expect(next).toHaveClass('max-md:before:border-t', 'max-md:before:-top-px');
    }
  });

  it("sets a group's description as the note under its card", () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            size: {
              type: 'object',
              title: 'Size',
              description: 'Outer dimensions',
              properties: { width: { type: 'number', default: 1 } },
            },
          },
        }}
        defaults={{ size: { width: 1 } }}
      />,
    );
    const note = within(section(document.body, 'Size')).getByText('Outer dimensions');
    expect(note).toHaveAttribute('data-slot', 'parameter-note');
    expect(note.previousElementSibling).toHaveAttribute('data-slot', 'parameter-section-card');
    expect(note).toHaveClass('mt-2', 'px-4', 'text-xs', 'text-muted-foreground');
  });
});

/** A manifest whose `width` unit Tau inferred from its name, as a model that declares no unit gets. */
const inferredWidthManifest = {
  bindings: {
    '/width': {
      parameter: { value: 'width', stability: 'stable' },
      schema: { resource: 'urn:taucad:test:parameters', pointer: '/properties/width' },
      representation: 'binary64',
      optional: false,
      nullable: false,
      unit: 'mm',
      sourceUnitCapability: 'change-source-unit:preserve-size:v1',
      quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
      space: 'linear',
      constraints: {},
    },
  },
  bindingDeclarations: {
    '/width': {
      unit: 'mm',
      provenance: {
        unit: {
          origin: 'inferred',
          producer: 'test',
          sourceRevision: 'source',
          profile: 'tau-educated-defaults-v1',
          rule: 'name-token-length-v1',
          evidence: 'width',
        },
      },
    },
  },
  provenance: {},
  source: { id: 'replicad', version: 'test', revision: 'source', capability: 'json-structure' },
} as unknown as ParameterManifest;

describe('Parameters on a phone: info glyphs and page keys', () => {
  it("should push the parameter's own page from its glyph, holding its control, its facts and Reset", () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: { width: { type: 'number', default: 100, description: 'Across the jaws, outside to outside.' } },
        }}
        defaults={{ width: 100 }}
        manifest={inferredWidthManifest}
      />,
    );
    const glyph = screen.getByRole('button', { name: 'About Width' });
    expect(glyph).toHaveAttribute('data-slot', 'parameter-info');
    expect(glyph).toHaveAttribute('aria-haspopup', 'dialog');
    expect(glyph).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(glyph);

    const page = pushedPage('Width');
    /* The control moves to the page, at the drawer's full width, and leaves its row while the page is open. */
    expect(page.querySelector('[data-slot=parameter-about-control] [data-slot=slider-input]')).not.toBeNull();
    expect(document.querySelectorAll('[data-slot=slider-input]')).toHaveLength(1);
    expect(page).toHaveTextContent('Across the jaws, outside to outside.');
    const facts = [...page.querySelectorAll('[data-slot=parameter-about-facts] > div')].map((row) => [
      row.querySelector('dt')?.textContent,
      row.querySelector('dd')?.textContent,
    ]);
    expect(facts).toContainEqual(['Default', '100 mm']);
    expect(facts).toContainEqual(['Unit', 'mm, inferred']);
    expect(facts).toContainEqual(['Key', 'width']);
    expect(page).toHaveTextContent('Tau guessed the unit of Width because the model does not declare one.');
    /* Reset is always drawn in the page's header, and disabled at the default (OP17). */
    expect(within(page).getByRole('button', { name: 'Reset Width' })).toBeDisabled();
    expect(glyph).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));

    expect(screen.queryByRole('region', { name: 'Width' })).toBeNull();
    expect(glyph).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelectorAll('[data-slot=slider-input]')).toHaveLength(1);
  });

  it('should give a parameter with nothing guessed a page too, and keep a switch in its row', () => {
    render(
      <PhoneDrawer
        schema={{ type: 'object', properties: { rounded: { type: 'boolean', default: true } } }}
        defaults={{ rounded: true }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'About Rounded' }));

    const page = pushedPage('Rounded');
    expect(page.querySelector('[data-slot=parameter-about-control]')).toBeNull();
    expect(page).toHaveTextContent('DefaultOn');
    expect(page).toHaveTextContent('Keyrounded');
  });

  it('should tell how the model follows a parameter on its page, with no second glyph in the row', () => {
    const holesLevel: ParameterLevel = { level: 'structural', reason: 'count' };
    const commit: ParameterCommit = {
      target: { authority: 'test', root: '/', entry: 'main.ts' },
      group: 'default',
      draft: () => undefined,
      setDraft: vi.fn(),
      subscribeDrafts: () => () => undefined,
      commit: vi.fn(),
      setValue: vi.fn(),
      levels: {
        level: (pointer) => (pointer === '/holes' ? holesLevel : undefined),
        subscribe: () => () => undefined,
      },
    };
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: { holes: { type: 'number', default: 4 }, width: { type: 'number', default: 20 } },
        }}
        defaults={{ holes: 4, width: 20 }}
        commit={commit}
      />,
    );
    expect(screen.queryByRole('button', { name: /rebuilds the model/u })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About Holes' }));
    expect(pushedPage('Holes')).toHaveTextContent('Rebuilds the modelIt sets how many of something there are');
  });

  it('should discard a refused text when the page resets the parameter', () => {
    const setDraft = vi.fn();
    render(
      <PhoneDrawer
        schema={{ type: 'object', properties: { width: { type: 'number', default: 20 } } }}
        defaults={{ width: 20 }}
        parameters={{ width: 30 }}
        commit={{
          target: { authority: 'test', root: '/', entry: 'main.ts' },
          group: 'default',
          draft: () => undefined,
          setDraft,
          subscribeDrafts: () => () => undefined,
          commit: vi.fn(),
          setValue: vi.fn(),
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'About Width' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Width' }));
    expect(setDraft).toHaveBeenCalledWith('/width', undefined);
  });

  it.each([
    [
      'inline',
      { title: 'Geometry', type: 'object', properties: { gap: { type: 'number', description: 'Radial gap.' } } },
    ],
    ['referenced', { $ref: '#/definitions/geometry' }],
  ] as const)('should keep a description that only an %s group key, not its shown title, repeats', (_, radial) => {
    render(
      <PhoneDrawer
        schema={
          {
            type: 'object',
            definitions: {
              geometry: {
                title: 'Geometry',
                type: 'object',
                properties: { gap: { type: 'number', description: 'Radial gap.' } },
              },
            },
            properties: { radial },
          } satisfies RJSFSchema
        }
      />,
    );
    expect(screen.getByText('Radial gap.')).toBeInTheDocument();
  });

  it('should hide a description that repeats the shown group title and name', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            r: {
              title: 'Radial',
              type: 'object',
              properties: { gap: { type: 'number', description: 'Radial gap.' } },
            },
          },
        }}
      />,
    );
    expect(screen.queryByText('Radial gap.')).toBeNull();
  });

  it('should count the heading a model gives a parameter among its names', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            thickness: { type: 'number', default: 3, description: 'Blade thickness.' },
            width: { type: 'number', default: 20, description: 'Blade width at the tip.' },
          },
        }}
        defaults={{ thickness: 3, width: 20 }}
        manifest={
          {
            ...emptyManifest,
            authoring: { fields: { '/thickness': { group: 'Blade' }, '/width': { group: 'Blade' } } },
          } satisfies ParameterManifest
        }
      />,
    );
    expect(field(section(document.body, 'Blade'), 'Thickness')).toBeInTheDocument();
    expect(screen.queryByText('Blade thickness.')).toBeNull();
    expect(screen.getByText('Blade width at the tip.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'About Width' }));
    expect(pushedPage('Width')).toBeInTheDocument();
  });

  it('should keep a description that repeats a heading the model gives a nested field, which no heading shows', () => {
    render(
      <PhoneDrawer
        schema={{
          type: 'object',
          properties: {
            geometry: {
              type: 'object',
              properties: { thickness: { type: 'number', default: 3, description: 'Blade thickness.' } },
            },
          },
        }}
        defaults={{ geometry: { thickness: 3 } }}
        manifest={
          {
            ...emptyManifest,
            authoring: { fields: { '/geometry/thickness': { group: 'Blade' } } },
          } satisfies ParameterManifest
        }
      />,
    );
    expect(screen.getByText('Blade thickness.')).toBeInTheDocument();
  });

  it('should render a page of plain fields and groups without a missing-key warning', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(
        <PhoneDrawer
          schema={{
            type: 'object',
            properties: {
              scale: { type: 'number', default: 1 },
              rounded: { type: 'boolean', default: true },
              body: { type: 'object', title: 'Body', properties: { width: { type: 'number', default: 40 } } },
              label: { type: 'string', default: 'Tau' },
            },
          }}
          defaults={{ scale: 1, rounded: true, body: { width: 40 }, label: 'Tau' }}
        />,
      );
      expect(document.querySelectorAll('[data-slot=parameter-page-card]')).toHaveLength(2);
      const keyWarnings = consoleError.mock.calls.filter((call) =>
        call.some((part) => /unique "key"/u.test(String(part))),
      );
      expect(keyWarnings).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });
});
