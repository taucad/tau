/**
 * The one hosted-unit pane every phone pane that shows one model at a time shares (Mobile UI Policy, Rule 14: no tabs
 * or splits on a phone; several of one kind are a list). Under a hosted header the pane shows one model: the model on
 * screen (the stage's shown view), or the one the person picked from the title pill until the view changes. With
 * several models the pill names the shown model's file and pushes a "Models" page; with one the title stays the pane's.
 */
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { File as FileGlyph } from 'lucide-react';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxGroup } from '@taucad/ui/components/combobox-responsive';
import type { WorkbenchUnit } from '#host/workbench-host.jsx';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import { PaneHeaderFill, PaneHeaderTitle } from '#paneview/pane-header-slots.jsx';

const noStageEntry = (): string | undefined => undefined;

/**
 * A model's name: its entry file's name.
 *
 * @param entryPath - The entry's project-relative path.
 * @returns The file name.
 * @public
 * @example <caption>Name a model.</caption>
 * ```typescript
 * import { unitName } from '@taucad/workbench-panes/paneview/hosted-unit';
 *
 * unitName('parts/lid.ts'); // 'lid.ts'
 * ```
 */
export const unitName = (entryPath: string): string => entryPath.slice(entryPath.lastIndexOf('/') + 1) || entryPath;

/**
 * Where a model's entry sits: its folder, or the project root.
 *
 * @param entryPath - The entry's project-relative path.
 * @returns The folder, as a row's description.
 * @public
 * @example <caption>Describe a model's place.</caption>
 * ```typescript
 * import { unitFolder } from '@taucad/workbench-panes/paneview/hosted-unit';
 *
 * unitFolder('parts/lid.ts'); // 'parts'
 * ```
 */
export const unitFolder = (entryPath: string): string => {
  const slash = entryPath.lastIndexOf('/');
  return slash <= 0 ? 'Project root' : entryPath.slice(0, slash);
};

/**
 * An entry's file icon from the host, else a generic file glyph.
 *
 * @param props - Names the entry whose file type picks the glyph.
 * @returns The host's glyph for that file type, or a generic file glyph.
 * @public
 * @example <caption>Draw a model's file icon beside its name.</caption>
 * ```tsx
 * <UnitIcon entryPath='parts/lid.ts' />
 * ```
 */
export function UnitIcon({ entryPath }: { readonly entryPath: string }): ReactNode {
  const { renderUnitIcon } = useWorkbenchPanesHost();
  return renderUnitIcon?.(entryPath) ?? <FileGlyph aria-hidden className='size-4 shrink-0 text-muted-foreground' />;
}

/**
 * A request to show a model, such as a reveal from a part's menu; a new object is a new request.
 *
 * @public
 */
export type HostedUnitRequest = { readonly entryPath: string };

/**
 * The model a hosted pane shows: the one the person picked, until the stage first changes, else the model on screen,
 * else the first (the main entry).
 *
 * @param units - The models, main first; at least one.
 * @param request - The latest request to show a model (a reveal), which counts as a pick.
 * @returns The shown model and how to pick another.
 * @public
 * @example <caption>Show the model on screen, or the one the person picked.</caption>
 * ```tsx
 * const { unit, choose } = useHostedUnit(units, undefined);
 * ```
 */
export function useHostedUnit(
  units: readonly WorkbenchUnit[],
  request: HostedUnitRequest | undefined,
): {
  readonly unit: WorkbenchUnit;
  readonly choose: (entryPath: string) => void;
} {
  const useStageEntryPath = useWorkbenchPanesHost().useStageEntryPath ?? noStageEntry;
  const stageEntryPath = useStageEntryPath();
  /* A request the pane mounts with (a reveal stored while it was away) is a pick too. */
  const [choice, setChoice] = useState<string | undefined>(request?.entryPath);
  const [seenRequest, setSeenRequest] = useState(request);
  const [seenStage, setSeenStage] = useState(stageEntryPath);
  /* The first stage change ends the pick: returning to the view it was made over shows that view's model again. */
  if (seenStage !== stageEntryPath) {
    setSeenStage(stageEntryPath);
    setChoice(undefined);
  }
  if (seenRequest !== request) {
    setSeenRequest(request);
    if (request !== undefined) {
      setChoice(request.entryPath);
    }
  }
  const find = (entryPath: string | undefined): WorkbenchUnit | undefined =>
    entryPath === undefined ? undefined : units.find((candidate) => candidate.entryPath === entryPath);
  const unit = find(choice) ?? find(stageEntryPath) ?? units[0]!;
  const choose = (entryPath: string): void => {
    setChoice(entryPath);
  };
  return { unit, choose };
}

/**
 * The "Models" list a one-model pane picks its model from: a row per model (icon, name, folder below) with a check on
 * the shown one, opened from the trigger given as `children`.
 *
 * @param props - The models, the shown one, what they are shown for, how to pick another and the trigger.
 * @returns The trigger and its list.
 * @public
 * @example <caption>Pick the model a pane shows from a button.</caption>
 * ```tsx
 * <UnitPicker units={units} entryPath={entryPath} description='Choose the model to show.' onSelect={choose}>
 *   <button type='button'>{unitName(entryPath)}</button>
 * </UnitPicker>
 * ```
 */
export function UnitPicker({
  units,
  entryPath,
  description,
  onSelect,
  children,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly entryPath: string;
  readonly description: string;
  readonly onSelect: (entryPath: string) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const groups = useMemo(
    (): ComboBoxGroup[] => [
      {
        key: 'models',
        rows: units.map((unit) => ({
          value: unit.entryPath,
          title: unitName(unit.entryPath),
          description: unitFolder(unit.entryPath),
          leading: { icon: <UnitIcon entryPath={unit.entryPath} /> },
          keywords: [unit.entryPath],
        })),
      },
    ],
    [units],
  );
  return (
    <ComboBoxResponsive
      groups={groups}
      value={entryPath}
      title='Models'
      description={description}
      searchPlaceHolder='Search models…'
      emptyListMessage='No models found.'
      onSelect={onSelect}
    >
      {children}
    </ComboBoxResponsive>
  );
}

/**
 * The title pill of a pane with several models: the shown model's file icon and name. It pushes the "Models" page.
 *
 * @param props - The models, the shown one, what they are shown for and how to pick another.
 * @returns The pill and its page.
 */
function HostedUnitPicker({
  units,
  entryPath,
  description,
  onSelect,
}: {
  readonly units: readonly WorkbenchUnit[];
  readonly entryPath: string;
  readonly description: string;
  readonly onSelect: (entryPath: string) => void;
}): React.JSX.Element {
  return (
    <UnitPicker units={units} entryPath={entryPath} description={description} onSelect={onSelect}>
      <PaneHeaderTitle
        title={unitName(entryPath)}
        leading={<UnitIcon entryPath={entryPath} />}
        aria-label={`Model: ${entryPath}`}
        aria-description='Switch model'
      />
    </UnitPicker>
  );
}

/**
 * A pane under a hosted header (a phone drawer) that shows one model at a time. It fills the drawer with `children` for
 * the shown model; with several models the header's title is the model pill. The pane hands its own actions to the
 * header's end slot from `children`. No Paneview, section stack or sash.
 *
 * @param props - The models (main first, at least one), what the pill's page says they are shown for, the latest
 * request to show one, and the body for the shown model.
 * @returns The hosted pane body.
 * @public
 * @example <caption>Show one model's logs under a phone drawer's header.</caption>
 * ```tsx
 * <HostedUnitPane units={units} description='Choose the model whose logs to show.'>
 *   {({ entryPath }) => <Logs entryPath={entryPath} />}
 * </HostedUnitPane>
 * ```
 */
export function HostedUnitPane({
  units,
  description,
  request,
  onSelect,
  children,
}: {
  readonly units: readonly WorkbenchUnit[];
  /** What the Models page chooses, such as "Choose the model whose parameters to show." */
  readonly description: string;
  readonly request?: HostedUnitRequest;
  /** Told the model a person picked, after the pane turns to it: a pane whose model must be on screen opens it. */
  readonly onSelect?: (entryPath: string) => void;
  readonly children: (unit: WorkbenchUnit) => ReactNode;
}): React.JSX.Element {
  const { unit, choose } = useHostedUnit(units, request);
  return (
    <>
      {units.length > 1 ? (
        <PaneHeaderFill name='title'>
          <HostedUnitPicker
            units={units}
            entryPath={unit.entryPath}
            description={description}
            onSelect={(entryPath) => {
              choose(entryPath);
              onSelect?.(entryPath);
            }}
          />
        </PaneHeaderFill>
      ) : null}
      {children(unit)}
    </>
  );
}
