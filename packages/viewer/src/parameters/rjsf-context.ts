import { createContext, useContext } from 'react';
import type { LengthSymbol } from '#constants/length-units.js';
import type { JSONValue, ParameterGroup } from '@taucad/types';
import type { ParameterManifest, ParameterSetOutcome, ParameterSetTarget } from '@taucad/parameters';
import type { FieldBase, FieldValueEdit, ParameterDraft } from '#parameters/parameter-edit.js';

/**
 * The units parameter fields display.
 * @public
 */
export type Units = {
  length: {
    displaySymbol: LengthSymbol;
  };
};

/**
 * A request to reset one parameter field to its default value.
 * @public
 */
export type RjsfFieldResetInput = {
  readonly fieldPath: readonly string[];
  readonly defaultValue: unknown;
};

/**
 * How the model on screen follows one parameter while it is dragged, and why.
 * @public
 */
export type ParameterLevel = Readonly<{
  /**
   * `pose` and `exact`: the view follows the drag with no rebuild. `first-order` and `structural`: the model is rebuilt.
   * The levels of `@taucad/scalar-core`.
   */
  level: 'pose' | 'exact' | 'first-order' | 'structural';
  /** A reason code of `@taucad/scalar-core`. A row shows it in words; one it does not know gets a general sentence. */
  reason: string;
  /**
   * Why a drag rebuilds the model for now although the level says the view can follow it. `no-program`: the build on
   * screen has no quick preview yet, or the drag in hand or a value just committed is past it. `other-view`: another view
   * of the model cannot follow a drag. `failed-build`: the last build failed, and nothing follows a drag until one
   * succeeds. Absent when it can.
   */
  blocked?: 'no-program' | 'other-view' | 'failed-build';
}>;

/**
 * Where rows read their level. Each row reads its own, so a new set of levels re-renders the markers alone.
 * @public
 */
export type ParameterLevelSource = Readonly<{
  /** One parameter's level, by JSON pointer; `undefined` draws no marker. */
  level(pointer: string): ParameterLevel | undefined;
  /** Observe the levels. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}>;

/**
 * Identity-stable handle for one authoritative parameter editor. It deliberately carries no value
 * and no revision: rows read their own field, so an edit to one field cannot invalidate every row.
 * @public
 */
export type ParameterCommit = Readonly<{
  target: ParameterSetTarget;
  group: string;
  /** How the model follows each field while it is dragged. Absent, no row shows a marker. */
  levels?: ParameterLevelSource;
  /** The draft a row left behind when it last unmounted, if it has one. */
  draft(pointer: string): ParameterDraft | undefined;
  /** Retain or clear one row's draft; `undefined` clears it. */
  setDraft(pointer: string, draft: Pick<ParameterDraft, 'text' | 'valid'> | undefined): void;
  /** Observe final settlement and drafts discarded elsewhere, such as by the unsaved-drafts dialog. */
  subscribeDrafts(listener: () => void): () => void;
  /**
   * Commit one field of the active group. `base` scopes the conflict to this field, and `transient`
   * pressure lets a newer value from the same drag displace an older queued one.
   */
  commit(field: FieldValueEdit): Promise<ParameterSetOutcome | undefined>;
  /** Commit one field of the active group; non-numeric widgets never rewrite the whole group. */
  setValue(field: Readonly<{ pointer: string; value: JSONValue; base: FieldBase }>): Promise<void>;
  /**
   * Show one field's in-flight drag value without persisting it (D2). Absent when the active kernel
   * did not declare that it can serve the drag lane, in which case the row previews the value alone
   * and the model re-renders on release.
   */
  scrub?(field: Readonly<{ pointer: string; value: JSONValue }>): void;
  /**
   * Whether the model follows a drag of this sample. Absent means it does whenever `scrub` is present; a lane that
   * drops some samples (a field with no slot for the parameter) answers per sample, so the viewer can say the model
   * updates on release.
   */
  followsScrub?(field: Readonly<{ pointer: string; value: JSONValue }>): boolean;
  /** End a drag. Its final resolves `true` only when the authoritative value no longer needs restoring. */
  endScrub?(final?: Promise<boolean>): Promise<void>;
  /**
   * Say which field is being dragged and the value it shows, so the viewer can show it over the model; `undefined`
   * ends the drag of the field `pointer` names, and no other field's: two fingers can drag two rows. The value is the row's own text with its unit, never a second formatting of the number.
   */
  announce?(activity: ParameterActivity | undefined, pointer: string): void;
}>;

/**
 * The field a person is dragging, as the viewer shows it over the model.
 * @public
 */
export type ParameterActivity = Readonly<{
  pointer: string;
  /** The field's shown name. */
  label: string;
  /** The value as the row shows it, with its unit. */
  valueText: string;
  /** Whether the model follows the drag; when `false` it changes on release. */
  isLive: boolean;
}>;

/**
 * How parameter edits apply: transiently, or committed through an authoritative editor.
 * @public
 */
export type ParameterEdit =
  | Readonly<{ kind: 'transient' }>
  | Readonly<{ kind: 'authoritative'; commit: ParameterCommit }>;

/**
 * The form context every parameter field and template receives from RJSF.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- RJSF uses this format for formContext
export type RJSFContext = {
  idPrefix: string;
  rootPresentation: 'catalog' | 'embedded';
  searchTerm: string;
  allExpanded: boolean;
  /** Disclosure choices survive virtual row remounts; replaced when Expand/Collapse all changes. */
  disclosure?: { readonly choices: Map<string, boolean> };
  resetSingleParameter: (input: RjsfFieldResetInput) => void;
  shouldShowField: (prettyLabel: string) => boolean;
  defaultParameters?: Record<string, unknown>;
  /** Whether each row prints its manifest facts under it (Parameter Presentation Policy, rule 6). */
  isShowingDetails?: boolean;
  /** Whether a phone's row pushes the field's own page (Parameter Presentation Policy, rule 9). */
  hasFieldPages?: boolean;
  units: Units;
  parameterManifest: ParameterManifest;
  /** The stored group, whose authored units refine each field's admitted binding. */
  parameterGroup?: ParameterGroup;
  parameterEdit: ParameterEdit;
};

/**
 * Layout details a parent parameter template passes to the fields nested inside it.
 * @public
 */
export type RjsfLayoutContextValue = {
  readonly embeddedDiscriminator?: string;
  readonly arrayItemAction?: {
    readonly label: string;
    readonly onRemove: () => void;
  };
  readonly objectArrayItem?: boolean;
  /** The object is the chosen schema of a pushed `oneOf`/`anyOf`: its fields are rows of the choice's page. */
  readonly isChoiceBranch?: boolean;
  /**
   * Where a field sits on a phone parameter page, when groups push pages: `page` is a field of the page itself, so a
   * group there is a labelled section with its fields open in its card; `section` is a field inside such a section's
   * card, so a group there is a row that pushes its own page. Unset is `page`.
   */
  readonly pushLevel?: 'page' | 'section';
  /** RJSF array identity and parent depth keep disclosure choices attached through removal/reorder. */
  readonly arrayDisclosure?: {
    readonly key: string;
    readonly parentDepth: number;
  };
};

/**
 * The layout context of a field with no enclosing template.
 * @public
 */
export const emptyRjsfLayoutContext: RjsfLayoutContextValue = {};

/**
 * React context carrying layout details from a parameter template to its nested fields.
 * @public
 */
export const rjsfLayoutContext = createContext<RjsfLayoutContextValue>(emptyRjsfLayoutContext);

/**
 * Reads the layout context of the nearest enclosing parameter template.
 *
 * @returns The layout context value.
 * @public
 */
export const useRjsfLayoutContext = (): RjsfLayoutContextValue => useContext(rjsfLayoutContext);
