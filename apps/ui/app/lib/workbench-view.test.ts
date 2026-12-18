import { describe, expect, it } from 'vitest';
import { defaultWorkbenchView } from '#lib/workbench-view.js';

describe('defaultWorkbenchView', () => {
  it('takes the first offered view the viewer presents', () => {
    const views = [
      { id: 'report', mimeType: 'application/json' },
      { id: 'field', mimeType: 'model/vnd.tau.field+json' },
      { id: 'model', mimeType: 'model/gltf-binary' },
    ];
    expect(defaultWorkbenchView(views, true)?.id).toBe('field');
  });

  it("takes a field kernel's meshed model where the viewer cannot draw a field", () => {
    const views = [
      { id: 'field', mimeType: 'model/vnd.tau.field+json' },
      { id: 'model', mimeType: 'model/gltf-binary' },
    ];
    expect(defaultWorkbenchView(views, false)?.id).toBe('model');
  });

  it('keeps a lone field view where the viewer cannot draw it, so the viewer says why', () => {
    const views = [{ id: 'field', mimeType: 'model/vnd.tau.field+json' }];
    expect(defaultWorkbenchView(views, false)?.id).toBe('field');
  });

  it('keeps the kernel order among presentable views', () => {
    const views = [
      { id: 'model', mimeType: 'model/gltf-binary' },
      { id: 'drawing', mimeType: 'image/svg+xml' },
    ];
    expect(defaultWorkbenchView(views)?.id).toBe('model');
  });

  it('falls back to the first view when none is presentable, so the viewer can name its media', () => {
    const views = [{ id: 'report', mimeType: 'application/json' }];
    expect(defaultWorkbenchView(views)?.id).toBe('report');
  });

  it('answers nothing when nothing is offered', () => {
    const none: ReadonlyArray<Readonly<{ id: string; mimeType: string }>> = [];
    expect(defaultWorkbenchView(none)).toBeUndefined();
  });

  it('never opens a BRep table by default: the mesh view comes first wherever it is offered', () => {
    const views = [
      { id: 'brep', mimeType: 'model/vnd.tau.brep-table' },
      { id: 'model', mimeType: 'model/gltf-binary' },
      { id: 'drawing', mimeType: 'image/svg+xml' },
    ];
    expect(defaultWorkbenchView(views, true)?.id).toBe('model');
    expect(defaultWorkbenchView(views, false)?.id).toBe('model');
  });

  it('keeps the field rules when a BRep table is offered beside a field', () => {
    const views = [
      { id: 'brep', mimeType: 'model/vnd.tau.brep-table' },
      { id: 'field', mimeType: 'model/vnd.tau.field+json' },
      { id: 'model', mimeType: 'model/gltf-binary' },
    ];
    expect(defaultWorkbenchView(views, true)?.id).toBe('field');
    expect(defaultWorkbenchView(views, false)?.id).toBe('model');
  });

  it('falls back past a BRep table to the first other view, and to nothing when only a table is offered', () => {
    expect(
      defaultWorkbenchView([
        { id: 'brep', mimeType: 'model/vnd.tau.brep-table' },
        { id: 'report', mimeType: 'application/json' },
      ])?.id,
    ).toBe('report');
    // A table-only offer opens no view by default, so the pane draws nothing until a view is chosen. No kernel offers
    // one: a BRep kernel keeps its mesh `model` view until gate GH (D24), and the runtime's default skips a table too.
    expect(defaultWorkbenchView([{ id: 'brep', mimeType: 'model/vnd.tau.brep-table' }], true)).toBeUndefined();
  });

  it('answers every mesh-only offer as before', () => {
    const cases: ReadonlyArray<readonly [ReadonlyArray<Readonly<{ id: string; mimeType: string }>>, string]> = [
      [[{ id: 'model', mimeType: 'model/gltf-binary' }], 'model'],
      [
        [
          { id: 'drawing', mimeType: 'image/svg+xml' },
          { id: 'model', mimeType: 'model/gltf-binary' },
        ],
        'drawing',
      ],
      [
        [
          { id: 'step', mimeType: 'model/step' },
          { id: 'model', mimeType: 'model/gltf-binary' },
        ],
        'model',
      ],
      [[{ id: 'step', mimeType: 'model/step' }], 'step'],
    ];
    for (const [views, expected] of cases) {
      expect(defaultWorkbenchView(views, true)?.id).toBe(expected);
      expect(defaultWorkbenchView(views, false)?.id).toBe(expected);
    }
  });
});
