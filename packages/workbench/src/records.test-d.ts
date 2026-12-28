// Mistakes the workbench-package option makes unrepresentable.
import { expectTypeOf, test } from 'vitest';
import type { MeasurementId } from '@taucad/project-core/measurement-id';
import { viewRecordV1Defaults, workbenchRecords } from '@taucad/workbench';
import type {
  NamedLayout,
  ViewFieldPath,
  ViewFieldValues,
  ViewerTab,
  WorkbenchTab,
  WorkbenchView,
  WorkbenchViewId,
} from '@taucad/workbench';

declare const bytes: Uint8Array<ArrayBuffer>;

test('records types', () => {
  const read = workbenchRecords.layout.read(bytes);

  // @ts-expect-error narrow `status` first: invalid bytes carry no record.
  void read.record;

  const pixels = workbenchRecords.layout.serialize({
    version: 1,
    lanes: { chat: true, workbench: true },
    viewer: { kind: 'group', tabs: [] },
    workbench: { kind: 'group', tabs: [] },
    // @ts-expect-error lane widths are CSS pixels: device record only (charter I4).
    chatWidth: 320,
  });

  // @ts-expect-error a tab is a view, a pane or a file; never a Dockview component name.
  const dockviewTab: WorkbenchTab = { kind: 'panel', component: 'parameters' };

  // @ts-expect-error `settings` is no pane this cut can show: the twelve pane ids are an enum (blueprint B4).
  const unknownPane: WorkbenchTab = { kind: 'pane', pane: 'settings' };

  // @ts-expect-error the viewer lane holds views only; a pane tab belongs in the workbench lane (V2 §2).
  const paneInViewer: ViewerTab = { kind: 'pane', pane: 'parameters' };

  // @ts-expect-error `iso` is not a preset; the vocabulary is the screenshot tool's (`isometric`).
  const iso: WorkbenchView['camera'] = { kind: 'preset', preset: 'iso' };

  // @ts-expect-error a look direction is three numbers in `tau:root` (from the model toward the camera; any length).
  const flatLook: WorkbenchView['camera'] = { kind: 'look', direction: [0, -1] };

  // @ts-expect-error the file's entry field is `entryPath` (library-api §5), not `entry`.
  const entry = workbenchRecords.view.serialize({ version: 1, entry: 'main.ts' });

  // @ts-expect-error graphicsBackend is this computer's capability: device record, never the project view.
  const backend = workbenchRecords.view.serialize({ version: 1, entryPath: 'main.ts', graphicsBackend: 'webgpu' });

  const componentsOnView = workbenchRecords.view.serialize({
    version: 1,
    entryPath: 'main.ts',
    // @ts-expect-error component display is per entry in entries.json, not a view field.
    components: { hidden: ['lid'] },
  });

  // @ts-expect-error a view's tab label is `name`, never a `title`: one word across the record, the tool and the snapshot.
  const title = workbenchRecords.view.serialize({ version: 1, entryPath: 'main.ts', title: 'Front' });

  // @ts-expect-error the up axis is a model convention, never a personal default (blueprint Finding 6).
  const personalUp: Partial<Omit<ViewFieldValues, 'upDirection'>> = { upDirection: 'y' };

  // @ts-expect-error a view field is a leaf path: `display` as a whole is not inheritable.
  const wholeDisplay: ViewFieldPath = 'display';

  // @ts-expect-error the format values are frozen: they never change without a new record version.
  viewRecordV1Defaults.fieldOfView = 45;

  // Read every value, so an unused-variable error can never stand in for the error a directive above expects.
  void [
    pixels,
    dockviewTab,
    unknownPane,
    paneInViewer,
    iso,
    flatLook,
    entry,
    backend,
    componentsOnView,
    title,
    personalUp,
    wholeDisplay,
  ];
});

test('record ids', () => {
  // The other names these records call `id` are the model's own text; these two are kinds.
  expectTypeOf<WorkbenchView['measurements'][number]['id']>().toEqualTypeOf<MeasurementId>();
  expectTypeOf<NamedLayout['views'][number]['id']>().toEqualTypeOf<WorkbenchViewId>();
});
