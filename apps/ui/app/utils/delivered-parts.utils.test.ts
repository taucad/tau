import { describe, expect, it } from 'vitest';
import { artifactSourceKey } from '@taucad/chat/rpc';
import {
  deliveredViewName,
  deliveryArchiveName,
  deliveryArtifactSourceKey,
  deliveryFormatWords,
  deliverySectionsOf,
  deliveryStemOf,
  groupDeliveredFiles,
} from '#utils/delivered-parts.utils.js';
import type { DeliveryDisplayKind, DeliveryEntry } from '#utils/delivered-parts.utils.js';

const models = new Set(['stl', 'step', 'stp', '3mf', 'obj', 'glb']);
const images = new Set(['png', 'webp', 'jpg']);

/** The display kind by extension alone: the rule under test takes the card's kind as given. */
const kindOf = (file: DeliveryEntry): DeliveryDisplayKind => {
  const format = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  return models.has(format) ? 'model' : images.has(format) ? 'image' : 'file';
};

const entry = (path: string, source?: string): DeliveryEntry => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  ...(source === undefined ? {} : { source }),
});

/** Each part's files' names, in order: what a row shows. */
const rowsOf = (files: readonly DeliveryEntry[]): string[][] =>
  groupDeliveredFiles(files, kindOf).parts.map((part) => part.files.map((file) => file.name));

describe('groupDeliveredFiles', () => {
  // ── The part-rule scene ─────────────────────────────────────────────────────

  it('should join the formats of one name in one place into one part when no source is named', () => {
    const files = [
      entry('exports/card-holder.stl'),
      entry('exports/card-holder.step'),
      entry('exports/card-holder.3mf'),
    ];

    expect(rowsOf(files)).toEqual([['card-holder.stl', 'card-holder.step', 'card-holder.3mf']]);
    expect(groupDeliveredFiles(files, kindOf).parts[0]?.name).toBe('card-holder');
  });

  it('should keep every file of a name apart when two of them share a format', () => {
    const files = [
      entry('.tau/artifacts/call_1__models_lid.ts-stl/lid.stl'),
      entry('.tau/artifacts/call_2__models_lid.ts-stl/lid.stl'),
      entry('.tau/artifacts/call_3__models_lid.ts-step/lid.step'),
    ];

    expect(rowsOf(files)).toEqual([['lid.stl'], ['lid.stl'], ['lid.step']]);
  });

  it('should keep one name from two sources as two rows', () => {
    const files = [entry('exports/lid.stl', 'models/box.ts'), entry('exports/lid.step', 'models/tray.ts')];

    expect(rowsOf(files)).toEqual([['lid.stl'], ['lid.step']]);
  });

  it('should join the exports of one source across calls, and never those of two sources', () => {
    const files = [
      entry('.tau/artifacts/call_1__models_card-holder.ts-stl/card-holder.stl'),
      entry('.tau/artifacts/call_2__models_card-holder.ts-step-ap214/card-holder.step'),
      entry('.tau/artifacts/call_3__other_card-holder.ts-step/card-holder.step'),
    ];

    expect(rowsOf(files)).toEqual([['card-holder.stl', 'card-holder.step'], ['card-holder.step']]);
  });

  it('should never join two variants of one source, even under one name, and join each variant across formats', () => {
    const files = [
      entry('.tau/artifacts/call_1__main.scad~0a1b2c3d-stl/main.stl'),
      entry('.tau/artifacts/call_2__main.scad~4e5f6a7b-step/main.step'),
      entry('.tau/artifacts/call_3__main.scad~4e5f6a7b-stl/main.stl'),
    ];

    expect(rowsOf(files)).toEqual([['main.stl'], ['main.step', 'main.stl']]);
  });

  it("should make an export's companions formats of its model's part, and never pictures", () => {
    const files = [
      entry('.tau/artifacts/call_1__models_mug.ts-obj/mug.obj'),
      entry('.tau/artifacts/call_1__models_mug.ts-obj/mug.mtl'),
      entry('.tau/artifacts/call_1__models_mug.ts-obj/texture.png'),
    ];
    const { images: pictures, parts } = groupDeliveredFiles(files, kindOf);

    expect(pictures).toEqual([]);
    expect(parts.map((part) => part.files.map((file) => file.name))).toEqual([['mug.obj', 'mug.mtl', 'texture.png']]);
  });

  it('should keep the names a kernel chose apart, a row each', () => {
    const files = [
      entry('.tau/artifacts/call_1__models_bracket.ts-stl/model.stl'),
      entry('.tau/artifacts/call_2__models_bracket.ts-step/assembly.step'),
    ];

    expect(rowsOf(files)).toEqual([['model.stl'], ['assembly.step']]);
  });

  it('should bound a join by place', () => {
    expect(rowsOf([entry('box/lid.stl'), entry('tray/lid.step')])).toEqual([['lid.stl'], ['lid.step']]);
  });

  it('should hold twelve files of four parts as four rows', () => {
    const files = ['bin', 'tray', 'lid', 'divider'].flatMap((name) =>
      ['stl', 'step', '3mf'].map((format) => entry(`exports/${name}.${format}`)),
    );

    expect(rowsOf(files)).toHaveLength(4);
    expect(rowsOf(files).flat()).toHaveLength(12);
  });

  it('should stand any other image as a picture and keep the order each part was first sent in', () => {
    const files = [
      entry('renders/iso.png'),
      entry('exports/plate.pdf'),
      entry('exports/plate.stl'),
      entry('renders/side.webp'),
    ];
    const { images: pictures, parts } = groupDeliveredFiles(files, kindOf);

    expect(pictures.map((file) => file.name)).toEqual(['iso.png', 'side.webp']);
    expect(parts.map((part) => part.files.map((file) => file.name))).toEqual([['plate.pdf', 'plate.stl']]);
  });

  it('should compare names without case and read a sliced plate as one format', () => {
    expect(rowsOf([entry('exports/Plate.STL'), entry('exports/plate.gcode.3mf')])).toEqual([
      ['Plate.STL', 'plate.gcode.3mf'],
    ]);
    expect(deliveryStemOf('plate.gcode.3mf')).toBe('plate');
    expect(deliveryFormatWords('plate.gcode.3mf')).toBe('GCODE.3MF');
    expect(deliveryFormatWords('README')).toBe('File');
  });
});

describe('deliveryArtifactSourceKey', () => {
  it('should read every path as artifactSourceKey beside the writer does', () => {
    const paths = [
      '.tau/artifacts/call_1__models_card-holder.ts-stl/card-holder.stl',
      '.tau/artifacts/call_2__models_card-holder.ts-step-ap214/card-holder.step',
      '.tau/artifacts/call_3__main-stl/main.stl',
      '.tau/artifacts/call_4__main.scad~0a1b2c3d-3mf/roof.3mf',
      '.tau/artifacts/call_5__Makefile~0a1b2c3d-stl/part.stl',
      '.tau/artifacts/call_1__send/1-plate.step.render.webp',
      '.tau/artifacts/card-holder.stl',
      'models/card-holder.stl',
      '.tau/artifacts/__x-stl/x.stl',
    ];

    expect(paths.map((path) => deliveryArtifactSourceKey(path))).toEqual(paths.map((path) => artifactSourceKey(path)));
  });
});

describe('deliverySectionsOf', () => {
  const rows = [{ source: 'a.ts' }, { source: 'b.ts' }, {}, { source: 'a.ts' }];

  it('should stand views of one source over every row as one block', () => {
    const views = [{ source: 'a.ts' }, { source: 'a.ts' }];

    expect(deliverySectionsOf(rows, views)).toEqual([{ source: 'a.ts', views, rows }]);
  });

  it('should divide by source when views show several, with rows of no viewed source last', () => {
    const views = [{ source: 'b.ts' }, { source: 'a.ts' }];
    const sections = deliverySectionsOf(rows, views);

    expect(sections.map((section) => [section.source, section.views.length, section.rows.length])).toEqual([
      ['a.ts', 1, 2],
      ['b.ts', 1, 1],
      [undefined, 0, 1],
    ]);
  });
});

describe('saved names', () => {
  it('should name the archive after the caption, slugged', () => {
    expect(deliveryArchiveName('Card holder: print files, renders and the drawing')).toBe(
      'card-holder-print-files-renders-and-the-drawing.zip',
    );
    expect(deliveryArchiveName('?!')).toBe('files.zip');
  });

  it('should name a capture view by its label, with its place when two labels slug alike, and a project image by its own name', () => {
    const views = [
      { label: 'Cable notch', path: `attachments/${'a'.repeat(64)}.webp`, isCapture: true },
      { label: 'Cable notch!', path: `attachments/${'b'.repeat(64)}.webp`, isCapture: true },
      { label: 'Top', path: `attachments/${'c'.repeat(64)}.webp`, isCapture: true },
      { label: 'Drawing', path: 'drawings/card-holder.png', isCapture: false },
    ];

    expect(views.map((view) => deliveredViewName(view, views, 'webp'))).toEqual([
      'cable-notch-1.webp',
      'cable-notch-2.webp',
      'top.webp',
      'card-holder.png',
    ]);
  });
});
