import { afterEach, describe, expect, it } from 'vitest';
import {
  discardLiveViewOptions,
  getLiveViewOptions,
  setLiveViewOptions,
  settleLiveViewOptions,
} from '#workbench-records/live-view-options.js';
import { exampleId } from '@taucad/ids/testing';
import { workbenchViewIdSchema } from '@taucad/workbench';

const viewPane1 = exampleId(workbenchViewIdSchema, 'pane-1');

describe('live view options', () => {
  afterEach(() => {
    setLiveViewOptions(viewPane1, undefined);
  });

  it('keeps a draft until the record holds the same options for the same kernel view', () => {
    const draft = { viewId: 'pcb', options: { pinNumbers: true, palette: 'fabrication' } };
    setLiveViewOptions(viewPane1, draft);

    // The record still holds the older options: the draft keeps leading, so the pane never steps back.
    settleLiveViewOptions(viewPane1, draft, { viewId: 'pcb', options: {} });
    settleLiveViewOptions(viewPane1, draft, { viewId: 'pcb', options: { pinNumbers: false, palette: 'fabrication' } });
    expect(getLiveViewOptions(viewPane1)).toBe(draft);

    // Another kernel view's record says nothing about this draft.
    settleLiveViewOptions(viewPane1, draft, { viewId: 'board', options: { pinNumbers: true, palette: 'fabrication' } });
    expect(getLiveViewOptions(viewPane1)).toBe(draft);

    // A record matching an older draft leaves the newer draft leading.
    const older = { viewId: 'pcb', options: { pinNumbers: true, palette: 'fabrication' } };
    settleLiveViewOptions(viewPane1, older, { viewId: 'pcb', options: { pinNumbers: true, palette: 'fabrication' } });
    expect(getLiveViewOptions(viewPane1)).toBe(draft);

    // Key order is not a difference.
    settleLiveViewOptions(viewPane1, draft, { viewId: 'pcb', options: { palette: 'fabrication', pinNumbers: true } });
    expect(getLiveViewOptions(viewPane1)).toBeUndefined();
  });

  it('discards only the draft that failed, never a newer one', () => {
    const failed = { viewId: 'pcb', options: { pinNumbers: true } };
    const newer = { viewId: 'pcb', options: { pinNumbers: false } };
    setLiveViewOptions(viewPane1, failed);
    setLiveViewOptions(viewPane1, newer);

    discardLiveViewOptions(viewPane1, failed);
    expect(getLiveViewOptions(viewPane1)).toBe(newer);

    discardLiveViewOptions(viewPane1, newer);
    expect(getLiveViewOptions(viewPane1)).toBeUndefined();
  });
});
