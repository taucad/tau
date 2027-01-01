import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActorRefFrom } from 'xstate';
import type { Rendering, RuntimeDocument } from '@taucad/runtime';
import { createBrepTablePreviewSource } from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import type {
  BrepTablePresented,
  BrepTablePreviewSource,
} from '@taucad/viewer/graphics/three/materials/brep-table-preview-source';
import { useCadSelector } from '#hooks/use-cad.js';
import { selectCadIsTableLate, selectCadTableAnswer } from '#machines/cad.machine.js';
import type { cadMachine } from '#machines/cad.machine.js';
import type { ShownTable, TableRequest } from '#machines/parameter-lane.js';

type SuccessfulRendering = Extract<Rendering, { success: true }>;

/** What a pane gives its viewer and its unit for the program lane; everything but `rendering` is absent when it is off. */
type TableLane = Readonly<{
  /** The rendering to show: the pane's own or the one before a late one, with its program once that has arrived. */
  rendering: Rendering | undefined;
  /** The pane shows a table and reports it to its unit. */
  isTable?: true;
  preview?: BrepTablePreviewSource;
  onPresented?: (presented: BrepTablePresented) => void;
  onRefused?: (content: Uint8Array<ArrayBuffer>) => void;
}>;

/** The table the viewer last read, with its program when that is what it read. */
type OnScreen = Readonly<{
  documentId: RuntimeDocument['id'];
  request: TableRequest;
  table: SuccessfulRendering;
  program?: SuccessfulRendering;
}>;

const asTable = (rendering: Rendering | undefined): SuccessfulRendering | undefined =>
  rendering?.success === true && rendering.artifact.mimeType === 'model/vnd.tau.brep-table' ? rendering : undefined;

/**
 * The table a pane stays with while the one that has arrived is late: the viewer goes on with the table under the
 * program's step, and ends the load of the late one itself.
 */
const useHeldTable = ({
  viewer,
  documentId,
  request,
  arrived,
}: Readonly<{
  viewer: string;
  documentId: RuntimeDocument['id'] | undefined;
  request: TableRequest;
  arrived: SuccessfulRendering | undefined;
}>): readonly [OnScreen | undefined, (onScreen: OnScreen) => void] => {
  const [onScreen, setOnScreen] = useState<OnScreen | undefined>(undefined);
  const selectIsLate = useMemo(
    () => (arrived === undefined ? () => false : selectCadIsTableLate(viewer, arrived)),
    [arrived, viewer],
  );
  const isLate = useCadSelector(selectIsLate, false);
  const isHeld = isLate && onScreen?.documentId === documentId && onScreen?.request === request;
  return [isHeld ? onScreen : undefined, setOnScreen];
};

/**
 * Join a pane's BRep table to its unit's program lane: tell the unit which table is on screen and where its drag steps
 * go, and show the table with its program once the unit has one. The unit draws the steps itself. While it draws one, a
 * table of an earlier drag that comes late stays off the screen.
 *
 * @param pane - The pane, its unit, its rendering and the request that gave it. `isEnabled` is the `parameterLane` flag,
 *   `isAnchor` the `parameterAnchors` flag.
 * @returns What the pane shows and passes to its viewer.
 */
export function useTableLane({
  isEnabled,
  isAnchor,
  viewer,
  cadRef,
  documentId,
  rendering: arrived,
  isFailed,
  request,
  readRecord,
}: Readonly<{
  isEnabled: boolean;
  /** A drag no program can follow may be drawn between the kernel's answers. */
  isAnchor: boolean;
  /** The pane, as its unit knows it. */
  viewer: string;
  cadRef: ActorRefFrom<typeof cadMachine> | undefined;
  /** The document whose own view gave `rendering`; `undefined` while the pane shows a picture from elsewhere. */
  documentId: RuntimeDocument['id'] | undefined;
  rendering: Rendering | undefined;
  /** The view failed for the current build, so `rendering` is an earlier one's. */
  isFailed: boolean;
  request: TableRequest;
  /** The parameter record now. */
  readRecord: () => Pick<ShownTable, 'record' | 'recordBytes'>;
}>): TableLane {
  const arrivedTable = isEnabled ? asTable(arrived) : undefined;
  const [held, setOnScreen] = useHeldTable({ viewer, documentId, request, arrived: arrivedTable });
  const table = held?.table ?? arrivedTable;
  const isJoined = table !== undefined && cadRef !== undefined && documentId !== undefined;
  const [preview] = useState(createBrepTablePreviewSource);
  const selectAnswer = useMemo(() => (isJoined ? selectCadTableAnswer(request) : () => undefined), [isJoined, request]);
  const answer = useCadSelector(selectAnswer, undefined);
  // An answer belongs to one build of one document: evaluation ids start again in each worker.
  const answered =
    answer?.documentId === documentId && answer?.evaluationId === table?.evaluationId ? answer?.rendering : undefined;
  // The unit may have the answer of its next build already, which says nothing of the table on screen.
  const offered = held?.program ?? answered;
  // One the viewer cannot draw takes nothing from the plain table, which it can.
  const [refusedProgram, setRefusedProgram] = useState<Uint8Array<ArrayBuffer> | undefined>(undefined);
  const program = offered?.artifact.content === refusedProgram ? undefined : offered;
  // What the viewer last read, and the rendering it was reported for.
  const reportedRef = useRef<Readonly<{ presented: BrepTablePresented; table: Rendering }> | undefined>(undefined);
  // Content read while its successor was on the way is not the pane's any more.
  const isShown = useCallback(
    (content: Uint8Array<ArrayBuffer>): boolean =>
      table !== undefined && (content === table.artifact.content || content === program?.artifact.content),
    [program, table],
  );
  const onPresented = useCallback(
    (presented: BrepTablePresented): void => {
      const { content, table: read, artifact } = presented;
      if (table === undefined || documentId === undefined || !isShown(content)) {
        return;
      }
      reportedRef.current = { presented, table };
      setOnScreen({
        documentId,
        request,
        table,
        ...(content === program?.artifact.content ? { program } : {}),
      });
      cadRef?.send({
        type: 'tableShown',
        viewer,
        shown: {
          documentId,
          rendering: table,
          request,
          content,
          table: read,
          ...readRecord(),
          preview,
          ...(isAnchor ? { isAnchor } : {}),
          ...(artifact === undefined ? {} : { artifact }),
        },
      });
    },
    [cadRef, documentId, isAnchor, isShown, preview, program, readRecord, request, table, viewer],
  );
  const leaveLane = useCallback((): void => {
    cadRef?.send({ type: 'tableUnavailable', viewer });
  }, [cadRef, viewer]);
  const onRefused = useCallback(
    (content: Uint8Array<ArrayBuffer>): void => {
      if (content === program?.artifact.content) {
        setRefusedProgram(content);
      } else if (isShown(content)) {
        leaveLane();
      }
    },
    [isShown, leaveLane, program],
  );
  // The viewer reads each content once, and a build can bring the bytes that are already on screen.
  useEffect(() => {
    const last = reportedRef.current;
    if (isJoined && last !== undefined && last.table !== table) {
      onPresented(last.presented);
    }
  }, [isJoined, onPresented, table]);
  useEffect(() => {
    if (isJoined && isFailed) {
      leaveLane();
    }
  }, [isFailed, isJoined, leaveLane]);
  return isJoined
    ? { rendering: program ?? table, isTable: true, preview, onPresented, onRefused }
    : { rendering: arrived };
}
