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
});
