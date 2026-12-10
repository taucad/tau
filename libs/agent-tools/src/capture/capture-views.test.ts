import { describe, expect, it } from 'vitest';

import {
  buildCaptureExportOptions,
  buildCardPictureExportOptions,
  canonicalCaptureViews,
  cardPictureSize,
  describeCaptureSection,
  resolveCaptureSectionKeep,
} from '#capture/capture-views.js';
import { buildViewerCaptureImageOptions } from '#capture/viewer-capture-options.js';

const sixAngles = ['front', 'back', 'right', 'left', 'top', 'bottom'] as const;

/* The literals the three call sites carried before this module existed
 * (`apps/ui/app/workers/agent-host.impl.ts`, `packages/host/src/agent-tools.ts`,
 * `apps/ui/app/services/retained-workspace-rpc-handler.ts`), with the viewer's
 * light-scheme look (`buildViewerCaptureImageOptions`) in place of their edge
 * width. A capture is only host-neutral if the recipe is byte-identical, so the
 * values are pinned here rather than described. */
const viewerLookAt1600 = buildViewerCaptureImageOptions({ width: 1600, height: 1600, colorScheme: 'light' });

const previousCommon = {
  width: 1600,
  height: 1600,
  ...viewerLookAt1600,
  background: '#242424',
  world: { up: '+z', forward: '-y', unit: 'meter' },
  axes: true,
  scaleBar: true,
};

const previousMultiAngle = {
  ...previousCommon,
  mode: 'batch',
  views: [
    { id: 'front', label: 'Front — View From −Y', direction: [0, -1, 0], up: [0, 0, 1] },
    { id: 'back', label: 'Back — View From +Y', direction: [0, 1, 0], up: [0, 0, 1] },
    { id: 'right', label: 'Right — View From +X', direction: [1, 0, 0], up: [0, 0, 1] },
    { id: 'left', label: 'Left — View From −X', direction: [-1, 0, 0], up: [0, 0, 1] },
    { id: 'top', label: 'Top — View From +Z', direction: [0, 0, 1], up: [0, 1, 0] },
    { id: 'bottom', label: 'Bottom — View From −Z', direction: [0, 0, -1], up: [0, 1, 0] },
  ].map((view) => ({
    id: view.id,
    label: view.label,
    camera: {
      framing: 'bounds',
      direction: view.direction,
      up: view.up,
      margin: 0.1,
      projection: { kind: 'orthographic' },
    },
  })),
  quality: 1,
};

const previousSingle = {
  ...previousCommon,
  mode: 'single',
  camera: {
    framing: 'bounds',
    direction: [0.6123724357, -0.6123724357, 0.5],
    up: [0, 0, 1],
    margin: 0.1,
    projection: { kind: 'perspective', verticalFieldOfView: 45 },
  },
  quality: 1,
};

describe('buildCaptureExportOptions', () => {
  it('should build the six orthographic angles as the multi-angle recipe with the viewer look', () => {
    expect(buildCaptureExportOptions({ angles: sixAngles, size: 1600 })).toStrictEqual(previousMultiAngle);
  });

  it('should build the isometric default as the single-view recipe with the viewer look', () => {
    expect(buildCaptureExportOptions({ angles: ['isometric'], size: 1600 })).toStrictEqual(previousSingle);
  });

  it('should batch any other angle list in one export, in the order asked, with only those views', () => {
    const options = buildCaptureExportOptions({ angles: ['left', 'isometric', 'top'], size: 1600 });
    expect(options.mode).toBe('batch');
    expect(options).toMatchObject({
      views: [
        {
          id: 'left',
          label: 'Left — View From −X',
          camera: { direction: [-1, 0, 0], projection: { kind: 'orthographic' } },
        },
        { id: 'isometric', label: 'Isometric', camera: previousSingle.camera },
        { id: 'top', label: 'Top — View From +Z', camera: { direction: [0, 0, 1], up: [0, 1, 0] } },
      ],
    });
    expect('views' in options ? options.views : []).toHaveLength(3);
    expect(buildCaptureExportOptions({ angles: ['front'], size: 1600 })).toMatchObject({
      mode: 'batch',
      views: [{ id: 'front' }],
    });
  });

  it('drops line rendering only when edges are explicitly disabled', () => {
    expect(buildCaptureExportOptions({ angles: ['isometric'], size: 1600, includeEdges: false })).toMatchObject({
      lines: false,
    });
    expect(buildCaptureExportOptions({ angles: ['isometric'], size: 1600, includeEdges: true })).not.toHaveProperty(
      'lines',
    );
    expect(buildCaptureExportOptions({ angles: ['isometric'], size: 1600 })).not.toHaveProperty('lines');
  });

  it('exposes the six canonical views in their canonical order', () => {
    expect(canonicalCaptureViews.map((view) => view.id)).toStrictEqual([
      'front',
      'back',
      'right',
      'left',
      'top',
      'bottom',
    ]);
  });
});

describe('capture sections', () => {
  it.each([
    // The single camera looks from +X, -Y, +Z, so each default keeps the half whose cut face looks at it.
    {
      section: { plane: 'xy', offset: 0.006 },
      keep: 'negative',
      plane: { point: [0, 0, 0.006], normal: [0, 0, -1] },
      kept: 'kept z ≤ 0.006 m',
    },
    {
      section: { plane: 'xz', offset: -0.0125 },
      keep: 'positive',
      plane: { point: [0, -0.0125, 0], normal: [0, 1, 0] },
      kept: 'kept y ≥ -0.0125 m',
    },
    {
      section: { plane: 'yz', offset: 0.04 },
      keep: 'negative',
      plane: { point: [0.04, 0, 0], normal: [-1, 0, 0] },
      kept: 'kept x ≤ 0.04 m',
    },
    {
      section: { plane: 'xy', offset: 0.194, keep: 'positive' },
      keep: 'positive',
      plane: { point: [0, 0, 0.194], normal: [0, 0, 1] },
      kept: 'kept z ≥ 0.194 m',
    },
  ] as const)(
    'should map $section.plane at $section.offset m to one retained half-space',
    ({ section, keep, plane, kept }) => {
      expect(resolveCaptureSectionKeep(section)).toBe(keep);
      expect(describeCaptureSection(section)).toContain(kept);
      for (const angles of [['isometric'], sixAngles] as const) {
        expect(buildCaptureExportOptions({ angles, size: 1600, section })).toMatchObject({
          sections: { planes: [plane] },
        });
        expect(buildCardPictureExportOptions({ angles, section })).toMatchObject({ sections: { planes: [plane] } });
      }
    },
  );

  it('adds no section to an uncut capture', () => {
    expect(buildCaptureExportOptions({ angles: ['isometric'], size: 1600 })).not.toHaveProperty('sections');
  });
});

describe('buildCardPictureExportOptions', () => {
  it('should draw the same angles in the card look: light, edged, transparent, no gizmo, scale bar or label, 4:3', () => {
    const card = buildCardPictureExportOptions({ angles: ['front', 'isometric'] });
    expect(card).toMatchObject({
      width: cardPictureSize.width,
      height: cardPictureSize.height,
      axes: false,
      scaleBar: false,
      mode: 'batch',
      views: [
        { id: 'front', camera: { direction: [0, -1, 0], projection: { kind: 'orthographic' } } },
        { id: 'isometric', camera: previousSingle.camera },
      ],
    });
    expect(card.width / card.height).toBe(4 / 3);
    expect(card).not.toHaveProperty('background');
    expect(card.lineWidth).toBeGreaterThanOrEqual(1);
    expect(card.lineColor).toBe(
      buildViewerCaptureImageOptions({ width: 800, height: 600, colorScheme: 'light' }).lineColor,
    );
    expect('views' in card ? card.views.map((view) => Object.keys(view)) : []).toStrictEqual([
      ['id', 'camera'],
      ['id', 'camera'],
    ]);
  });

  it('should draw one angle as a single export and keep the working capture as it was', () => {
    const working = buildCaptureExportOptions({ angles: ['isometric'], size: 1600 });
    expect(buildCardPictureExportOptions({ angles: ['isometric'] })).toMatchObject({
      mode: 'single',
      camera: previousSingle.camera,
    });
    expect(working).toStrictEqual(previousSingle);
  });

  it("should follow the working capture's edges and a saved view's camera, cuts and display", () => {
    expect(buildCardPictureExportOptions({ angles: ['top'], includeEdges: false })).toMatchObject({ lines: false });
    const camera = {
      framing: 'fixed',
      position: [1, -1, 1],
      target: [0, 0, 0],
      up: [0, 0, 1],
      projection: { kind: 'orthographic', verticalSpan: 0.1, zoom: 1 },
    } as const;
    const card = buildCardPictureExportOptions({
      angles: ['isometric'],
      workbench: {
        camera,
        planes: [{ point: [0, 0, 0.01], normal: [0, 0, -1] }],
        display: { surfaces: false, lines: true, gizmo: true },
      },
    });
    expect(card).toMatchObject({
      mode: 'single',
      camera,
      surfaces: false,
      axes: false,
      sections: { planes: [{ point: [0, 0, 0.01], normal: [0, 0, -1] }] },
    });
    expect(card).not.toHaveProperty('lines');
  });
});
