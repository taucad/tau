import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  isKnownPaneId,
  knownPanesOnly,
  paneIdSchema,
  workbenchLaneTabSchema,
  workbenchRecords,
  workbenchTabSchema,
} from '@taucad/workbench';

/* A pane no build of Tau names: the rule is the same for every id this build does not know. */
const unknown = 'retired-pane';
const encode = (value: unknown): Uint8Array<ArrayBuffer> => new TextEncoder().encode(JSON.stringify(value));
const pane = (id: string) => ({ kind: 'pane', pane: id }) as const;
const file = (path: string) => ({ kind: 'file', path }) as const;
const layoutWith = (workbench: unknown) => ({
  version: 1,
  lanes: { chat: true, workbench: true },
  viewer: { kind: 'group', tabs: [{ kind: 'view', view: 'front' }] },
  workbench,
});

describe('unknown pane ids', () => {
  it('drops an unknown pane tab from a layout and keeps every other tab', () => {
    const read = workbenchRecords.layout.read(
      encode(
        layoutWith({
          kind: 'split',
          direction: 'column',
          children: [
            { kind: 'group', tabs: [pane('parameters'), pane(unknown), file('docs/review.md')], active: 2 },
            { kind: 'group', tabs: [pane('model')] },
          ],
        }),
      ),
    );

    expect(read).toEqual({
      status: 'current',
      unknownPanes: [unknown],
      record: layoutWith({
        kind: 'split',
        direction: 'column',
        children: [
          { kind: 'group', tabs: [pane('parameters'), file('docs/review.md')], active: 1 },
          { kind: 'group', tabs: [pane('model')] },
        ],
      }),
    });
  });

  it('shows the last tab when the active tab is the unknown one', () => {
    const read = workbenchRecords.layout.read(
      encode(layoutWith({ kind: 'group', tabs: [pane('parameters'), pane(unknown), pane('model')], active: 1 })),
    );

    expect(read).toMatchObject({
      status: 'current',
      record: { workbench: { kind: 'group', tabs: [pane('parameters'), pane('model')] } },
    });
    expect(read.status === 'current' ? read.record.workbench : undefined).not.toHaveProperty('active');
  });

  it('removes a group the drop empties and collapses its split into the remaining child at the split size', () => {
    const read = workbenchRecords.layout.read(
      encode(
        layoutWith({
          kind: 'split',
          direction: 'row',
          children: [
            { kind: 'group', size: 1, tabs: [pane('parameters')] },
            {
              kind: 'split',
              size: 2,
              direction: 'column',
              children: [
                { kind: 'group', size: 3, tabs: [pane(unknown)] },
                { kind: 'group', size: 1, tabs: [pane('model')] },
              ],
            },
          ],
        }),
      ),
    );

    expect(read).toMatchObject({
      status: 'current',
      record: {
        workbench: {
          kind: 'split',
          direction: 'row',
          children: [
            { kind: 'group', size: 1, tabs: [pane('parameters')] },
            { kind: 'group', size: 2, tabs: [pane('model')] },
          ],
        },
      },
    });
  });

  it('leaves a lane the drop empties as one empty group, the launcher a reset layout shows', () => {
    const read = workbenchRecords.layout.read(
      encode(
        layoutWith({
          kind: 'split',
          direction: 'row',
          children: [
            { kind: 'group', tabs: [pane(unknown)], active: 0 },
            { kind: 'group', tabs: [pane('another-retired-pane')] },
          ],
        }),
      ),
    );

    expect(read).toEqual({
      status: 'current',
      unknownPanes: [unknown, 'another-retired-pane'],
      record: layoutWith({ kind: 'group', tabs: [] }),
    });
  });

  it('keeps a launcher group that was already empty', () => {
    const workbench = {
      kind: 'split',
      direction: 'row',
      children: [
        { kind: 'group', tabs: [] },
        { kind: 'group', tabs: [pane(unknown), pane('model')] },
      ],
    };
    const read = workbenchRecords.layout.read(encode(layoutWith(workbench)));

    expect(read).toMatchObject({
      status: 'current',
      record: {
        workbench: {
          kind: 'split',
          children: [
            { kind: 'group', tabs: [] },
            { kind: 'group', tabs: [pane('model')] },
          ],
        },
      },
    });
  });

  it('drops unknown pane keys from the device record and unknown pane tabs from a named layout', () => {
    const device = workbenchRecords.device.read(
      encode({
        version: 1,
        laneWidths: { chat: 320, workbench: 400 },
        compactAuxiliary: 'chat',
        mobileTab: 'viewer',
        sections: { model: {}, [unknown]: { 'main.ts': { expanded: true, size: 120 } } },
        fileSidebars: {},
        graphicsBackend: 'webgl',
        panes: { [unknown]: { pinned: true }, parameters: { compact: true } },
      }),
    );
    expect(device).toMatchObject({
      status: 'current',
      unknownPanes: [unknown],
      record: { sections: { model: {} }, panes: { parameters: { compact: true } } },
    });
    expect(device.status === 'current' ? device.record.panes : undefined).not.toHaveProperty(unknown);

    expect(
      workbenchRecords.namedLayout.read(encode({ version: 1, workbench: { kind: 'group', tabs: [pane(unknown)] } })),
    ).toEqual({
      status: 'current',
      unknownPanes: [unknown],
      record: { version: 1, workbench: { kind: 'group', tabs: [] }, views: [] },
    });
  });

  it('reports nothing for a record that names only known panes, and still refuses every other error', () => {
    const known = workbenchRecords.layout.read(encode(layoutWith({ kind: 'group', tabs: [pane('parameters')] })));
    expect(known).not.toHaveProperty('unknownPanes');

    expect(
      workbenchRecords.layout.read(encode(layoutWith({ kind: 'group', tabs: [pane(unknown), { kind: 'pane' }] }))),
    ).toMatchObject({ status: 'invalid-preserved', code: 'INVALID_RECORD' });
    expect(
      workbenchRecords.layout.read(
        encode({ ...layoutWith({ kind: 'group', tabs: [] }), viewer: { kind: 'group', tabs: [pane(unknown)] } }),
      ),
    ).toMatchObject({ status: 'current', record: { viewer: { kind: 'group', tabs: [] } } });
  });

  it('never writes an unknown pane and keeps the tool grammar strict', () => {
    expect(() =>
      workbenchRecords.layout.serialize(
        layoutWith({ kind: 'group', tabs: [pane(unknown)] }) as Parameters<typeof workbenchRecords.layout.serialize>[0],
      ),
    ).toThrow();
    expect(workbenchTabSchema.safeParse(pane(unknown)).success).toBe(false);
    expect(workbenchLaneTabSchema.safeParse(pane(unknown)).success).toBe(false);
    expect(isKnownPaneId('parameters')).toBe(true);
    expect(isKnownPaneId(unknown)).toBe(false);
  });

  it('drops unknown panes from a tolerant list and keeps its JSON Schema', () => {
    const ids = knownPanesOnly(z.array(paneIdSchema).max(16));
    const refused = knownPanesOnly(
      z.array(z.strictObject({ tab: workbenchTabSchema, reason: z.enum(['debug-only']) })),
    );

    expect(ids.parse(['parameters', unknown, 'model'])).toEqual(['parameters', 'model']);
    expect(knownPanesOnly(z.array(workbenchTabSchema)).parse([pane(unknown), file('a.ts'), pane('model')])).toEqual([
      file('a.ts'),
      pane('model'),
    ]);
    expect(
      refused.parse([
        { tab: pane(unknown), reason: 'debug-only' },
        { tab: pane('kernel'), reason: 'debug-only' },
      ]),
    ).toEqual([{ tab: pane('kernel'), reason: 'debug-only' }]);
    expect(ids.safeParse('parameters').success).toBe(false);
    expect(z.toJSONSchema(ids, { io: 'input' })).toEqual(
      z.toJSONSchema(z.array(paneIdSchema).max(16), { io: 'input' }),
    );
  });
});
