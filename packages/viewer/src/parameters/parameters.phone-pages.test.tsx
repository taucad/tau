import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RJSFSchema } from '@rjsf/utils';
import type { ParameterManifest } from '@taucad/parameters';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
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
}: {
  readonly schema: RJSFSchema;
  readonly defaults?: Record<string, unknown>;
}): React.JSX.Element {
  const pages = usePushPageHostState();
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <PushPageHostProvider value={pages.host}>
        <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
          <TooltipProvider>
            <Parameters
              parameters={{}}
              defaultParameters={defaults}
              jsonSchema={schema}
              units={{ length: { displaySymbol: 'mm' } }}
              parameterManifest={emptyManifest}
              parameterEdit={{ kind: 'transient' }}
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
});
