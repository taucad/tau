import { describe, expect, it } from 'vitest';
import {
  maxSnapshotFileTreeEntries,
  maxSnapshotManifestBytes,
  messageMetadataSchema,
  snapshotSchema,
} from '#schemas/metadata.schema.js';

describe('messageMetadataSchema', () => {
  it('should accept a row carrying the live createdAt + status fields', () => {
    const row = { createdAt: 1_700_000_000_000, status: 'success' };

    const result = messageMetadataSchema.safeParse(row);

    expect(result.success, result.success ? '' : JSON.stringify(result.error.issues)).toBe(true);
  });

  it('should accept the empty object — every field is optional', () => {
    const result = messageMetadataSchema.safeParse({});

    expect(result.success, result.success ? '' : JSON.stringify(result.error.issues)).toBe(true);
  });

  it('should reject a row whose status field is the wrong type', () => {
    const result = messageMetadataSchema.safeParse({ status: 42 });

    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues[0];
      expect(issue?.path).toEqual(['status']);
    }
  });
});

describe('snapshotSchema', () => {
  it('accepts the kernel object and refuses a reason that is not the neutral one', () => {
    const kernel = {
      preference: 'auto',
      owner: { kernel: 'openscad', entryPath: 'main.scad' },
      available: ['openscad'],
      unavailable: [{ kernel: 'zoo', reason: 'not available here' }],
      guidance: 'This project uses OpenSCAD.',
    };

    expect(snapshotSchema.safeParse({ kernel }).success).toBe(true);
    expect(
      snapshotSchema.safeParse({ kernel: { ...kernel, unavailable: [{ kernel: 'zoo', reason: 'requires Pro' }] } })
        .success,
    ).toBe(false);
    expect(snapshotSchema.safeParse({ kernel: { ...kernel, preference: 'Auto' } }).success).toBe(false);
  });

  it('drops pane ids the server does not know from a workbench snapshot an other build sent, keeping the rest', () => {
    const workbench = {
      layoutDigest: 'missing',
      lanes: { chat: true, workbench: true },
      visible: [
        { kind: 'pane', pane: 'retired-pane' },
        { kind: 'pane', pane: 'parameters' },
      ],
      views: [],
      entries: [],
      unavailable: ['retired-pane', 'kernel'],
      refused: [
        { tab: { kind: 'pane', pane: 'retired-pane' }, reason: 'debug-only' },
        { tab: { kind: 'pane', pane: 'console' }, reason: 'debug-only' },
      ],
    };

    expect(snapshotSchema.parse({ workbench }).workbench).toEqual({
      ...workbench,
      visible: [{ kind: 'pane', pane: 'parameters' }],
      unavailable: ['kernel'],
      refused: [{ tab: { kind: 'pane', pane: 'console' }, reason: 'debug-only' }],
    });
  });

  it('accepts a basic file when its text line count is unknown', () => {
    expect(
      snapshotSchema.safeParse({
        fileTree: [{ path: 'main.ts', name: 'main.ts', type: 'file', size: 5 }],
        activeFile: { path: 'main.ts', name: 'main.ts' },
      }).success,
    ).toBe(true);
    expect(
      snapshotSchema.safeParse({
        fileTree: [{ path: 'main.ts', name: 'main.ts', type: 'file', size: 5, contentKind: 'text' }],
      }).success,
    ).toBe(false);
  });

  it('accepts a snapshot with no manifest and no completeness mark, as an older client sends it (SN-1)', () => {
    const fileTree = [{ path: 'main.ts', name: 'main.ts', type: 'file', size: 5 }];

    expect(snapshotSchema.parse({ fileTree })).toEqual({ fileTree });
  });

  it('carries the manifest up to its bound and a completeness mark that is only ever true (SN-1)', () => {
    const manifest = '{ "main": "main.ts" }';

    expect(snapshotSchema.parse({ fileTree: [], fileTreeComplete: true, manifest })).toEqual({
      fileTree: [],
      fileTreeComplete: true,
      manifest,
    });
    expect(snapshotSchema.safeParse({ fileTreeComplete: false }).success).toBe(false);
    expect(snapshotSchema.safeParse({ manifest: 'x'.repeat(maxSnapshotManifestBytes) }).success).toBe(true);
    expect(snapshotSchema.safeParse({ manifest: 'x'.repeat(maxSnapshotManifestBytes + 1) }).success).toBe(false);
  });

  it("accepts an older client's unbounded file tree rather than refusing the turn", () => {
    const fileTree = Array.from({ length: maxSnapshotFileTreeEntries + 1 }, (_, index) => ({
      path: `src/f-${String(index)}.ts`,
      name: `f-${String(index)}.ts`,
      type: 'file',
      size: 1,
    }));

    expect(snapshotSchema.safeParse({ fileTree }).success).toBe(true);
  });
});

describe('workbench snapshot', () => {
  it('accepts adoption and refusal facts and drops a pane outside the approved vocabulary', () => {
    const workbench = {
      layoutDigest: 'missing',
      lanes: { chat: true, workbench: true },
      visible: [{ kind: 'pane', pane: 'parameters' }],
      views: [{ id: 'front', name: 'Front', entryPath: 'main.ts', camera: 'front' }],
      entries: [{ path: 'main.ts', renderTimeout: 180_000, hidden: 2 }],
      unavailable: ['kernel', 'console'],
      refused: [{ tab: { kind: 'pane', pane: 'kernel' }, reason: 'debug-only' }],
    };
    expect(snapshotSchema.safeParse({ workbench }).success).toBe(true);
    expect(
      snapshotSchema.parse({ workbench: { ...workbench, unavailable: ['unknown'] } }).workbench?.unavailable,
    ).toEqual([]);
    expect(snapshotSchema.safeParse({ workbench: { ...workbench, unavailable: 'kernel' } }).success).toBe(false);
  });
});
