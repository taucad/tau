import { useCallback, useMemo, useState } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { Rendering } from '@taucad/runtime';
import { createBrepTablePreviewSource } from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import type {
  BrepTablePresented,
  BrepTablePreviewSource,
} from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { useCadSelector } from '#hooks/use-cad.js';
import { selectCadTableAnswer } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { TableRequest } from '#machines/parameter-lane.js';

type SuccessfulRendering = Extract<Rendering, { success: true }>;

/** What a pane gives its viewer and its unit for the program lane; everything but `rendering` is absent when it is off. */
type TableLane = Readonly<{
  /** The rendering to show: the pane's own, or the same table with its program once that has arrived. */
  rendering: Rendering | undefined;
  /** The pane shows a table and reports it to its unit. */
  isTable?: true;
  preview?: BrepTablePreviewSource;
  onPresented?: (presented: BrepTablePresented) => void;
}>;

const asTable = (rendering: Rendering | undefined): SuccessfulRendering | undefined =>
  rendering?.success === true && rendering.artifact.mimeType === 'model/vnd.tau.brep-table' ? rendering : undefined;

/**
 * Join a pane's BRep table to its unit's program lane: tell the unit which table is on screen and where its drag steps
 * go, and show the table with its program once the unit has one. The unit draws the steps itself.
 *
 * @param pane - The pane, its unit, its rendering and the request that gave it. `isEnabled` is the `parameterLane` flag.
 * @returns What the pane shows and passes to its viewer.
 */
export function useTableLane({
  isEnabled,
  viewer,
  cadRef,
  rendering,
  request,
  readRecord,
}: Readonly<{
  isEnabled: boolean;
  /** The pane, as its unit knows it. */
  viewer: string;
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
  const onPresented = useCallback(
    ({ content, table: read, artifact }: BrepTablePresented): void => {
      // A table read while its successor was on the way is not the pane's any more.
      if (table === undefined || (content !== table.artifact.content && content !== program?.artifact.content)) {
        return;
      }
      cadRef?.send({
        type: 'tableShown',
        viewer,
        shown: {
          rendering: table,
          request,
          content,
          table: read,
          record: readRecord(),
          preview,
          ...(artifact === undefined ? {} : { artifact }),
        },
      });
    },
    [cadRef, preview, program, readRecord, request, table, viewer],
  );
  return isJoined ? { rendering: program ?? rendering, isTable: true, preview, onPresented } : { rendering };
}
