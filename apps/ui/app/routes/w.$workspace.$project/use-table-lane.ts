import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { Rendering } from '@taucad/runtime';
import { createBrepTablePreviewSource } from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import type {
  BrepTablePresented,
  BrepTablePreviewSource,
} from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { useCadSelector } from '#hooks/use-cad.js';
import { selectCadTableAnswer, selectCadTablePreview } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { TablePreview, TableRequest } from '#machines/parameter-lane.js';

type SuccessfulRendering = Extract<Rendering, { success: true }>;

/** What a pane gives its viewer and its unit for the program lane; everything but `rendering` is absent when it is off. */
type TableLane = Readonly<{
  /** The rendering to show: the pane's own, or the same table with its program once that has arrived. */
  rendering: Rendering | undefined;
  preview?: BrepTablePreviewSource;
  onPresented?: (presented: BrepTablePresented) => void;
}>;

const asTable = (rendering: Rendering | undefined): SuccessfulRendering | undefined =>
  rendering?.success === true && rendering.artifact.mimeType === 'model/vnd.tau.brep-table' ? rendering : undefined;

/**
 * Join a pane's BRep table to its unit's program lane: tell the unit which table is on screen, show the table with its
 * program when the unit has one, and draw the unit's drag previews with no React render.
 *
 * @param pane - The pane, its unit, its rendering and the request that gave it. `isEnabled` is the `parameterLane` flag.
 * @returns What the pane shows and passes to its viewer.
 */
export function useTableLane({
  isEnabled,
  viewerId,
  cadRef,
  rendering,
  request,
  readRecord,
}: Readonly<{
  isEnabled: boolean;
  viewerId: string;
  cadRef: ActorRefFrom<typeof cadMachine> | undefined;
  rendering: Rendering | undefined;
  request: TableRequest;
  /** The parameter record's values now. */
  readRecord: () => Readonly<Record<string, unknown>>;
}>): TableLane {
  const table = isEnabled ? asTable(rendering) : undefined;
  const isJoined = table !== undefined && cadRef !== undefined;
  const [preview] = useState(createBrepTablePreviewSource);
  const selectAnswer = useMemo(() => (isJoined ? selectCadTableAnswer(request) : () => undefined), [isJoined, request]);
  const answer = useCadSelector(selectAnswer, undefined);
  // An answer belongs to one build: the same table built again is asked about again.
  const program = answer?.evaluationId === table?.evaluationId ? answer?.rendering : undefined;

  const presented = useRef<BrepTablePresented | undefined>(undefined);
  const reported = useRef<Readonly<{ table: SuccessfulRendering; content: unknown }> | undefined>(undefined);
  const report = useCallback((): void => {
    const onScreen = presented.current;
    if (cadRef === undefined || table === undefined || onScreen === undefined) {
      return;
    }
    const { content, artifact } = onScreen;
    const isCurrent = content === table.artifact.content || content === program?.artifact.content;
    if (!isCurrent || (reported.current?.table === table && reported.current.content === content)) {
      return;
    }
    reported.current = { table, content };
    cadRef.send({
      type: 'tableShown',
      viewerId,
      shown: {
        rendering: table,
        request,
        content,
        table: onScreen.table,
        record: readRecord(),
        ...(artifact === undefined ? {} : { artifact }),
      },
    });
  }, [cadRef, program, readRecord, request, table, viewerId]);
  // A build can answer with the very bytes on screen, which the viewer has no reason to present again.
  useEffect(report, [report]);
  const onPresented = useCallback(
    (next: BrepTablePresented): void => {
      presented.current = next;
      report();
    },
    [report],
  );

  useEffect(() => {
    if (!isJoined) {
      return undefined;
    }
    let drawn: TablePreview | undefined;
    const subscription = cadRef.subscribe((snapshot) => {
      const next = selectCadTablePreview(snapshot);
      if (next?.plan === drawn?.plan) {
        return;
      }
      drawn = next;
      if (next === undefined) {
        preview.clear();
      } else if (preview.show(next) !== 'drawn') {
        // Within the send that asked for the step, so the kernel lane answers the step itself and not the next one.
        cadRef.send({ type: 'previewRefused', preview: next });
      }
    });
    return () => {
      subscription.unsubscribe();
      preview.clear();
      reported.current = undefined;
      cadRef.send({ type: 'tableShown', viewerId, shown: undefined });
    };
  }, [cadRef, isJoined, preview, viewerId]);

  return isJoined ? { rendering: program ?? rendering, preview, onPresented } : { rendering };
}
