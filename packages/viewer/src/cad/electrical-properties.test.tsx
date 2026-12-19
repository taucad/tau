import { render, screen, within } from '@testing-library/react';
import { admitElectrical, electricalPadIdSchema, electricalViaIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { describe, expect, it } from 'vitest';
import { ElectricalFeatureCard } from '#cad/electrical-properties.jsx';
import type { BoardFeatureId } from '#graphics/metadata/electrical-inspect.js';
import {
  electricalDocumentFixture,
  twoBoardElectricalDocumentText,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

const admitted = (text: string): TauElectricalPayload => {
  const outcome = admitElectrical(text);
  if (outcome.status !== 'admitted') {
    throw new Error('The fixture is admitted.');
  }
  return outcome.payload;
};

/** The two-board fixture with `hole` drilled through J1's pad. */
const withHole = (hole: Readonly<{ size: readonly [number, number]; plated: boolean }>): TauElectricalPayload => {
  const document = JSON.parse(twoBoardElectricalDocumentText()) as { pads: Array<{ id: string; hole?: unknown }> };
  return admitted(
    JSON.stringify({
      ...document,
      pads: document.pads.map((pad) => (pad.id === 'pad:j1.1' ? { ...pad, hole } : pad)),
    }),
  );
};

/** The card's value for `label`. */
const fact = (card: HTMLElement, label: string): string | undefined =>
  within(card).getByText(label).nextElementSibling?.textContent ?? undefined;

const renderCard = (document: TauElectricalPayload, featureId: BoardFeatureId, title: string): HTMLElement => {
  render(<ElectricalFeatureCard electrical={{ document, featureId }} />);
  return screen.getByRole('region', { name: title });
};

describe('ElectricalFeatureCard (charter W5)', () => {
  it('gives a slotted hole both its width and height', () => {
    const slot = renderCard(
      withHole({ size: [1.2, 0.6], plated: true }),
      electricalPadIdSchema.parse('pad:j1.1'),
      'Pad',
    );
    expect(fact(slot, 'Hole')).toBe('1.2 mm × 0.6 mm, plated');
  });

  it('gives a round hole its diameter alone', () => {
    const round = renderCard(
      withHole({ size: [0.8, 0.8], plated: false }),
      electricalPadIdSchema.parse('pad:j1.1'),
      'Pad',
    );
    expect(fact(round, 'Hole')).toBe('0.8 mm');
  });

  it("names a feature's layers from its own board when two boards reuse the layer ids", () => {
    const document = admitted(twoBoardElectricalDocumentText());
    const firstPad = renderCard(document, electricalPadIdSchema.parse('pad:j1.1'), 'Pad');
    expect(fact(firstPad, 'Layer')).toBe(
      electricalDocumentFixture.boards[0]!.layers.map(({ name }) => name).join(', '),
    );
  });

  it("names a second board's via layers from that board", () => {
    const via = renderCard(admitted(twoBoardElectricalDocumentText()), electricalViaIdSchema.parse('via:1'), 'Via');
    expect(fact(via, 'Layers')).toBe('Second top, Second bottom');
  });
});
