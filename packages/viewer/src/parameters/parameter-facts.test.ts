import { describe, expect, it } from 'vitest';
import type { ParameterFieldProjection } from '@taucad/parameters';
import { descriptionRestatesName, parameterFacts } from '#parameters/parameter-facts.js';

const text = (facts: ReturnType<typeof parameterFacts>): string =>
  facts.map((fact) => (fact.label === undefined ? fact.value : `${fact.label} ${fact.value}`)).join(' · ');

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test names only the projection fields the facts read
const projectionOf = (fields: Record<string, unknown>): ParameterFieldProjection => fields as ParameterFieldProjection;

describe('descriptionRestatesName', () => {
  it.each([
    ['Blade thickness.', 'Blades Thickness'],
    ['The width of the jaw', 'Jaw Width'],
    ['hubDiameter', 'Hub Diameter'],
    ['', 'Anything'],
  ])('should call %j a restatement of %j', (description, name) => {
    expect(descriptionRestatesName(description, name)).toBe(true);
  });

  it.each([
    ['Shaft bore diameter.', 'Bore'],
    ['Angle between the blade tip and the radial direction.', 'Backsweep'],
    ['Measured across the flats', 'Jaw Width'],
  ])('should keep %j under %j', (description, name) => {
    expect(descriptionRestatesName(description, name)).toBe(false);
  });
});

describe('parameterFacts', () => {
  it('should list default, range, step, kind, unit origin and key in reading order', () => {
    const facts = parameterFacts({
      projection: projectionOf({
        status: 'unit-bearing',
        instancePointer: '/blades/backsweep',
        constraints: { minimum: 0, maximum: 60, multipleOf: 1 },
        quantityKind: 'plane-angle',
        adornment: '°',
        unitOrigin: 'declared',
      }),
      defaultValue: 35,
    });

    expect(text(facts)).toBe('Default 35 ° · 0 to 60 ° · Step 1 ° · Plane angle · Declared unit · blades.backsweep');
    expect(facts.at(-1)).toEqual({ topic: 'Key', value: 'blades.backsweep', isCode: true });
  });

  it('should show numbers in the row’s display unit', () => {
    const facts = parameterFacts({
      projection: projectionOf({
        instancePointer: '/width',
        constraints: { minimum: 25.4, maximum: 254 },
        adornment: 'in',
        unitOrigin: 'project',
      }),
      defaultValue: 50.8,
      toDisplay: (value) => value / 25.4,
    });

    expect(text(facts)).toBe('Default 2 in · 1 to 10 in · Project unit · width');
  });

  it('should name a single limit, and a whole number without a step', () => {
    const projection = { instancePointer: '/count', representation: 'safe-integer' };

    expect(
      text(
        parameterFacts({ projection: projectionOf({ ...projection, constraints: { minimum: 3 } }), defaultValue: 7 }),
      ),
    ).toBe('Default 7 · Minimum 3 · Whole number · count');
    expect(
      text(
        parameterFacts({
          projection: projectionOf({ ...projection, constraints: { exclusiveMaximum: 12 } }),
          defaultValue: 7,
        }),
      ),
    ).toBe('Default 7 · Below 12 · Whole number · count');
  });

  it('should say when a limit itself is not admitted, and use the tighter of two stated limits', () => {
    const range = (constraints: Record<string, number>) =>
      text(parameterFacts({ projection: projectionOf({ instancePointer: '', constraints }), defaultValue: undefined }));

    expect(range({ exclusiveMinimum: 0, maximum: 60 })).toBe('Above 0 to 60');
    expect(range({ minimum: 0, exclusiveMaximum: 12 })).toBe('0 to below 12');
    expect(range({ exclusiveMinimum: 3 })).toBe('Above 3');
    expect(range({ minimum: 0, exclusiveMinimum: 0, maximum: 10, exclusiveMaximum: 20 })).toBe('Above 0 to 10');
  });

  it('should keep every digit of a declared number and round only an inexact conversion', () => {
    const projection = projectionOf({ instancePointer: '', constraints: { multipleOf: 0.000125 }, adornment: 'in' });

    expect(text(parameterFacts({ projection, defaultValue: 1_234_567 }))).toBe(
      'Default 1,234,567 in · Step 0.000125 in',
    );
    expect(text(parameterFacts({ projection, defaultValue: 1_234_567_890_123 }))).toBe(
      'Default 1,234,567,890,123 in · Step 0.000125 in',
    );
    expect(text(parameterFacts({ projection, defaultValue: 0.1 + 0.2 }))).toBe('Default 0.3 in · Step 0.000125 in');
    expect(text(parameterFacts({ projection, defaultValue: 11, toDisplay: (value) => value / 25.4 }))).toBe(
      'Default 0.4331 in · Step 0.000004921 in',
    );
  });

  it('should name a quantity kind by its last name, whatever vocabulary address carries it', () => {
    const kind = (quantityKind: string) =>
      text(
        parameterFacts({ projection: projectionOf({ instancePointer: '', quantityKind }), defaultValue: undefined }),
      );

    expect(kind('http://qudt.org/vocab/quantitykind/Length')).toBe('Length');
    expect(kind('http://qudt.org/vocab/quantitykind/PlaneAngle')).toBe('Plane angle');
    expect(kind('plane-angle')).toBe('Plane angle');
  });

  it('should print the step an author gives a slider, and prefer a required one', () => {
    const authored = projectionOf({ instancePointer: '', authoring: { step: 0.5 }, adornment: 'mm' });
    expect(text(parameterFacts({ projection: authored, defaultValue: 3 }))).toBe('Default 3 mm · Step 0.5 mm');
    expect(text(parameterFacts({ projection: { ...authored, constraints: { multipleOf: 2 } }, defaultValue: 4 }))).toBe(
      'Default 4 mm · Step 2 mm',
    );
  });

  it('should write numbers in the locale of the row', () => {
    const projection = projectionOf({ instancePointer: '', constraints: { minimum: 0.5, maximum: 1500 } });
    expect(text(parameterFacts({ projection, defaultValue: 1.5, locale: 'de-DE' }))).toBe('Default 1,5 · 0,5 to 1.500');
  });

  it('should convert a step as a difference', () => {
    const projection = projectionOf({ instancePointer: '', authoring: { step: 1 }, adornment: '°F' });
    expect(
      text(
        parameterFacts({
          projection,
          defaultValue: 20,
          toDisplay: (value) => value * 1.8 + 32,
          toDisplayStep: (value) => value * 1.8,
        }),
      ),
    ).toBe('Default 68 °F · Step 1.8 °F');
  });

  it('should print the default the projection holds after a source-unit change', () => {
    const projection = projectionOf({ instancePointer: '', constraints: { default: 10 }, adornment: 'mm' });
    expect(text(parameterFacts({ projection, defaultValue: 100, toDisplay: (value) => value * 10 }))).toBe(
      'Default 100 mm',
    );
  });

  it('should give a bare field its default and its key, and invent nothing (rule 8)', () => {
    expect(
      text(parameterFacts({ projection: projectionOf({ instancePointer: '/jawWidth' }), defaultValue: 140 })),
    ).toBe('Default 140 · jawWidth');
    expect(
      text(parameterFacts({ projection: projectionOf({ instancePointer: '/is~1open' }), defaultValue: true })),
    ).toBe('Default On · is/open');
    expect(text(parameterFacts({ projection: projectionOf({ instancePointer: '/label' }), defaultValue: 'M8' }))).toBe(
      'Default M8 · label',
    );
    expect(text(parameterFacts({ projection: projectionOf({ instancePointer: '/list' }), defaultValue: [1] }))).toBe(
      'list',
    );
  });
});
