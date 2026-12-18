import { setup, types } from 'xstate';
import { eventSchemas } from '#machines/machine-schemas.js';
import type { GeometryComponentManifest } from '@taucad/types';
import type { ElectricalNetId } from '@taucad/electrical';
import { keepsElectricalId } from '#graphics/metadata/electrical-manifest.js';
import type { ElectricalFeatureId } from '#graphics/metadata/electrical-manifest.js';
import type {
  PersistedModelComponentDisplayState,
  PersistedModelComponentDisplayUnitState,
} from '#graphics/graphics-settings.js';
import { omitEmptyComponentDisplayState } from '#graphics/graphics-settings.js';
import { describeFault } from '#machines/machine-fault.js';

/**
 * The surface that raised a model interaction.
 * @public
 */
export type ModelInteractionSource = 'viewer' | 'explorer' | 'chat' | 'screenshot' | 'unknown';
/**
 * Why the viewer currently ignores pointer hover over model components.
 * @public
 */
export type ViewerHoverSuppressionReason =
  | 'cameraControls'
  | 'sectionViewTransform'
  | 'measureTool'
  | 'viewportGizmo'
  | 'toolOverlay';

/**
 * Hover, selection, focus and display state for the components of one model unit.
 * @public
 */
export type ModelInteractionUnitState = {
  /** The manifest in use: the model's (a GLB or a field) when one is loaded, else a drawing's (charter D11). */
  readonly manifest?: GeometryComponentManifest;
  /** The manifest a GLB or field view loaded; it takes precedence over every drawing's. */
  readonly modelManifest?: GeometryComponentManifest;
  /** Manifests PCB drawings built from their electrical document, by the offering view; the latest is the fallback. */
  readonly drawingManifests?: Readonly<Record<string, GeometryComponentManifest>>;
  /**
   * The keys of `drawingManifests` in the order they were offered, oldest first. Kept apart because an object lists
   * integer-like keys (`"1"`, `"2"`) numerically, whatever order they arrived in.
   */
  readonly drawingOfferOrder?: readonly string[];
  /** The selected pad, trace, via or pour, beside the component selection; transient, never persisted. */
  readonly selectedFeatureId?: ElectricalFeatureId;
  /** Nets drawn highlighted (emphasis, not selection); transient, never persisted. */
  readonly highlightedNetIds?: readonly ElectricalNetId[];
  readonly hoveredComponentId?: string;
  /** The pad, trace, via or pour under the pointer in a board view; transient, never persisted. */
  readonly hoveredFeatureId?: ElectricalFeatureId;
  readonly selectedComponentIds: readonly string[];
  readonly focusedComponentId?: string;
  readonly hiddenComponentIds: readonly string[];
  readonly isolatedComponentIds: readonly string[];
  readonly opacityByComponentId: Readonly<Record<string, number>>;
};

/**
 * Context of the model interaction machine: every unit's state in order, with revisions that count all changes and display changes.
 * @public
 */
export type ModelInteractionContext = {
  /** The first defect this actor caught at its root (MC-R12), the likeliest cause of any after it; it keeps its state and answers every event. */
  fault?: string;
  unitsById: Record<string, ModelInteractionUnitState>;
  unitOrder: string[];
  revision: number;
  displayRevision: number;
  lastInteractionSource: ModelInteractionSource;
};

/**
 * Input to the model interaction machine: the persisted component display state to restore.
 * @public
 */
export type ModelInteractionInput = {
  componentDisplay?: PersistedModelComponentDisplayState;
};

/**
 * Events the model interaction machine accepts.
 * @public
 */
export type ModelInteractionEvent =
  | { type: 'loadManifest'; unitId: string; manifest: GeometryComponentManifest; source?: ModelInteractionSource }
  | {
      type: 'clearManifest';
      unitId: string;
      /**
       * The model manifest's last view left: when no drawing manifest is left to fall back to, the selection, feature
       * selection, net highlight and focus go too. A fallback keeps every id it still has (charter D11).
       */
      releasesSelection?: boolean;
      source?: ModelInteractionSource;
    }
  /** A PCB drawing view offers the manifest it built from its electrical document; used while no model manifest is loaded. */
  | {
      type: 'loadDrawingManifest';
      unitId: string;
      offerKey: string;
      manifest: GeometryComponentManifest;
      source?: ModelInteractionSource;
    }
  /** The drawing view withdraws its manifest: it closed, or its drawing has no electrical document any more. */
  | { type: 'clearDrawingManifest'; unitId: string; offerKey: string; source?: ModelInteractionSource }
  /** Selects a pad, trace, via or pour of the unit's electrical document, or clears that selection. */
  | {
      type: 'selectFeature';
      unitId: string;
      featureId: ElectricalFeatureId | undefined;
      source?: ModelInteractionSource;
    }
  /** Replaces the highlighted nets; ids the unit's electrical document lacks are dropped. */
  | {
      type: 'setHighlightedNets';
      unitId: string;
      netIds: readonly ElectricalNetId[];
      source?: ModelInteractionSource;
    }
  | { type: 'restoreComponentDisplay'; componentDisplay?: PersistedModelComponentDisplayState }
  | { type: 'rekeySourceUnits'; oldPath: string; newPath: string }
  | { type: 'pruneSourceUnits'; path: string }
  /** The part under the pointer, and in a board view the pad, trace, via or pour there (a trace has no part). */
  | {
      type: 'setHoveredComponent';
      unitId: string;
      componentId: string | undefined;
      featureId?: ElectricalFeatureId;
      source?: ModelInteractionSource;
    }
  | { type: 'toggleComponentSelection'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'selectComponent'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'clearSelection'; unitId: string; source?: ModelInteractionSource }
  | { type: 'hideComponent'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'showComponent'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'showHiddenComponents'; unitId: string; source?: ModelInteractionSource }
  | { type: 'isolateComponent'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'clearIsolation'; unitId: string; source?: ModelInteractionSource }
  | {
      type: 'setComponentOpacity';
      unitId: string;
      componentId: string;
      opacity: number;
      source?: ModelInteractionSource;
    }
  | { type: 'resetComponentOpacities'; unitId: string; source?: ModelInteractionSource }
  | { type: 'focusComponent'; unitId: string; componentId: string; source?: ModelInteractionSource }
  | { type: 'clearFocus'; unitId: string; source?: ModelInteractionSource };

const clampOpacity = (opacity: number): number => Math.min(1, Math.max(0, opacity));

const createEmptyUnitState = (): ModelInteractionUnitState => ({
  manifest: undefined,
  modelManifest: undefined,
  drawingManifests: {},
  drawingOfferOrder: [],
  selectedFeatureId: undefined,
  highlightedNetIds: [],
  hoveredComponentId: undefined,
  hoveredFeatureId: undefined,
  selectedComponentIds: [],
  focusedComponentId: undefined,
  hiddenComponentIds: [],
  isolatedComponentIds: [],
  opacityByComponentId: {},
});

// Shared frozen singleton for absent units so `getModelInteractionUnitState`
// returns a stable reference — `useSelector`'s `Object.is` then short-circuits
// re-renders. Frozen (incl. nested empties) because every action spreads it
// into a fresh object and never mutates it in place.
const emptyUnitState: ModelInteractionUnitState = Object.freeze({
  ...createEmptyUnitState(),
  drawingManifests: Object.freeze({}),
  drawingOfferOrder: Object.freeze([]),
  highlightedNetIds: Object.freeze([]),
  selectedComponentIds: Object.freeze([]),
  hiddenComponentIds: Object.freeze([]),
  isolatedComponentIds: Object.freeze([]),
  opacityByComponentId: Object.freeze({}),
});

const createUnitStateFromPersisted = (
  unit: PersistedModelComponentDisplayUnitState | undefined,
): ModelInteractionUnitState => ({
  ...createEmptyUnitState(),
  hiddenComponentIds: [...(unit?.hiddenComponentIds ?? [])],
  isolatedComponentIds: [...(unit?.isolatedComponentIds ?? [])],
  opacityByComponentId: { ...unit?.opacityByComponentId },
});

function hydrateUnitsFromComponentDisplay(
  componentDisplay: PersistedModelComponentDisplayState | undefined,
): Pick<ModelInteractionContext, 'unitsById' | 'unitOrder'> {
  if (!componentDisplay) {
    return { unitsById: {}, unitOrder: [] };
  }

  const entries = Object.entries(componentDisplay.unitsById);
  return {
    unitsById: Object.fromEntries(entries.map(([unitId, unit]) => [unitId, createUnitStateFromPersisted(unit)])),
    unitOrder: entries.map(([unitId]) => unitId),
  };
}

/**
 * Builds the interaction unit id for a source file.
 *
 * @param sourceFile - The source file's path.
 * @returns The unit id.
 * @public
 */
export function createSourceModelInteractionUnitId(sourceFile: string): string {
  return `file:${sourceFile}`;
}

function createGeometryModelInteractionUnitId(geometryHash: string): string {
  return `geometry:${geometryHash}`;
}

/**
 * Resolves a model's interaction unit id from an explicit id, else its source file, else its geometry hash.
 *
 * @param options - The explicit id, source file, geometry hash or manifest to derive from.
 * @returns The unit id, or `anonymous-model` when nothing identifies the model.
 * @public
 */
export function deriveModelInteractionUnitId({
  unitId,
  sourceFile,
  geometryHash,
  manifest,
}: {
  readonly unitId?: string;
  readonly sourceFile?: string;
  readonly geometryHash?: string;
  readonly manifest?: GeometryComponentManifest;
}): string {
  if (unitId) {
    return unitId;
  }

  const resolvedSourceFile = sourceFile ?? manifest?.sourceFile;
  if (resolvedSourceFile) {
    return createSourceModelInteractionUnitId(resolvedSourceFile);
  }

  const resolvedGeometryHash = geometryHash ?? manifest?.geometryHash;
  if (resolvedGeometryHash) {
    return createGeometryModelInteractionUnitId(resolvedGeometryHash);
  }

  return 'anonymous-model';
}

/**
 * Reads one unit's interaction state, or an empty state when the unit is unknown.
 *
 * @param context - The machine's context.
 * @param unitId - The unit to read.
 * @returns The unit's state.
 * @public
 */
export function getModelInteractionUnitState(
  context: Pick<ModelInteractionContext, 'unitsById'>,
  unitId: string,
): ModelInteractionUnitState {
  return context.unitsById[unitId] ?? emptyUnitState;
}

function hasComponent(unit: ModelInteractionUnitState, componentId: string | undefined): componentId is string {
  if (!componentId) {
    return false;
  }
  return Boolean(unit.manifest?.nodesById[componentId]);
}

/**
 * Whether the unit's electrical document has an object with this id.
 *
 * @param unit - The unit.
 * @param id - A feature or net id.
 * @returns `true` when the manifest in use carries an admitted document that has it.
 */
function hasElectricalObject(unit: ModelInteractionUnitState, id: ElectricalFeatureId | ElectricalNetId): boolean {
  return unit.manifest !== undefined && keepsElectricalId(id, { previous: unit.manifest, next: unit.manifest });
}

const withRevision = ({
  context,
  source,
  displayChanged = false,
}: {
  readonly context: ModelInteractionContext;
  readonly source?: ModelInteractionSource;
  readonly displayChanged?: boolean;
}) => ({
  revision: context.revision + 1,
  displayRevision: displayChanged ? context.displayRevision + 1 : context.displayRevision,
  lastInteractionSource: source ?? 'unknown',
});

const pruneIdsForManifest = (manifest: GeometryComponentManifest, ids: readonly string[]): string[] =>
  ids.filter((id) => Boolean(manifest.nodesById[id]));

const pruneOpacityForManifest = (
  manifest: GeometryComponentManifest,
  opacityByComponentId: Readonly<Record<string, number>>,
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(opacityByComponentId).filter(([componentId]) => Boolean(manifest.nodesById[componentId])),
  );

/**
 * The unit moved to another manifest: component ids are pruned to the new manifest; a feature or net id is kept only
 * when the new document has it and it is durable, or the new document is the same evaluation (I11).
 *
 * @param unit - The unit before the change.
 * @param manifest - The manifest now in use.
 * @returns The unit with every held id reconciled.
 */
const reconcileUnitForManifest = (
  unit: ModelInteractionUnitState,
  manifest: GeometryComponentManifest,
): ModelInteractionUnitState => ({
  ...unit,
  manifest,
  selectedFeatureId:
    unit.selectedFeatureId !== undefined &&
    keepsElectricalId(unit.selectedFeatureId, { previous: unit.manifest, next: manifest })
      ? unit.selectedFeatureId
      : undefined,
  highlightedNetIds: (unit.highlightedNetIds ?? []).filter((id) =>
    keepsElectricalId(id, { previous: unit.manifest, next: manifest }),
  ),
  hoveredComponentId: undefined,
  hoveredFeatureId: undefined,
  selectedComponentIds: pruneIdsForManifest(manifest, unit.selectedComponentIds),
  focusedComponentId:
    unit.focusedComponentId && manifest.nodesById[unit.focusedComponentId] ? unit.focusedComponentId : undefined,
  hiddenComponentIds: pruneIdsForManifest(manifest, unit.hiddenComponentIds),
  isolatedComponentIds: pruneIdsForManifest(manifest, unit.isolatedComponentIds),
  opacityByComponentId: pruneOpacityForManifest(manifest, unit.opacityByComponentId),
});

/**
 * The manifest a unit uses: its model manifest, else the drawing manifest offered last.
 *
 * @param unit - The unit, with its model and drawing manifests updated.
 * @returns The manifest to use, or `undefined` when the unit has none.
 */
const manifestInUse = (
  unit: Pick<ModelInteractionUnitState, 'modelManifest' | 'drawingManifests' | 'drawingOfferOrder'>,
): GeometryComponentManifest | undefined => {
  if (unit.modelManifest !== undefined) {
    return unit.modelManifest;
  }
  const latest = unit.drawingOfferOrder?.findLast((key) => unit.drawingManifests?.[key] !== undefined);
  return latest === undefined ? undefined : unit.drawingManifests?.[latest];
};

/**
 * Applies a change of the unit's model or drawing manifests: the unit moves to the manifest now in use, reconciling
 * every held id, or, when none is left, keeps its selection for the next manifest as `clearManifest` always has.
 *
 * @param unit - The unit with its model and drawing manifests already changed.
 * @returns The unit using the resolved manifest.
 */
const resolveUnitManifest = (unit: ModelInteractionUnitState): ModelInteractionUnitState => {
  const next = manifestInUse(unit);
  if (next === undefined) {
    return { ...unit, manifest: undefined, hoveredComponentId: undefined, hoveredFeatureId: undefined };
  }
  return manifestsMatch(unit.manifest, next) ? { ...unit, manifest: next } : reconcileUnitForManifest(unit, next);
};

/**
 * Clears a unit's selection, net highlight and focus when asked and no manifest is left to hold them.
 *
 * @param unit - The unit after its manifest changed.
 * @param releases - Whether the change asked for the selection to go with the last manifest.
 * @returns The unit, released or unchanged.
 */
const releaseUnitSelection = (
  unit: ModelInteractionUnitState,
  releases: boolean | undefined,
): ModelInteractionUnitState =>
  releases === true && unit.manifest === undefined
    ? {
        ...unit,
        selectedComponentIds: [],
        selectedFeatureId: undefined,
        highlightedNetIds: [],
        focusedComponentId: undefined,
      }
    : unit;

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function recordsEqual(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const entriesA = Object.entries(a);
  const entriesB = Object.entries(b);
  return entriesA.length === entriesB.length && entriesA.every(([key, value]) => b[key] === value);
}

function omitRecordKey<Value>(record: Readonly<Record<string, Value>>, key: string): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([candidate]) => candidate !== key));
}

function displayStateEqual(previous: ModelInteractionUnitState, next: ModelInteractionUnitState): boolean {
  return (
    arraysEqual(previous.hiddenComponentIds, next.hiddenComponentIds) &&
    arraysEqual(previous.isolatedComponentIds, next.isolatedComponentIds) &&
    recordsEqual(previous.opacityByComponentId, next.opacityByComponentId)
  );
}

function serializeUnitDisplayState(
  unit: ModelInteractionUnitState,
): PersistedModelComponentDisplayUnitState | undefined {
  const hiddenComponentIds = [...unit.hiddenComponentIds].sort();
  const isolatedComponentIds = [...unit.isolatedComponentIds].sort();
  const opacityEntries = Object.entries(unit.opacityByComponentId)
    .filter(([, opacity]) => opacity !== 1)
    .sort(([left], [right]) => left.localeCompare(right));

  const serialized: PersistedModelComponentDisplayUnitState = {
    ...(hiddenComponentIds.length > 0 ? { hiddenComponentIds } : {}),
    ...(isolatedComponentIds.length > 0 ? { isolatedComponentIds } : {}),
    ...(opacityEntries.length > 0 ? { opacityByComponentId: Object.fromEntries(opacityEntries) } : {}),
  };

  return Object.keys(serialized).length > 0 ? serialized : undefined;
}

/**
 * Serializes the hidden, isolated and opacity state of every unit for persistence.
 *
 * @param context - The machine's context.
 * @returns The persisted display state, or `undefined` when nothing is hidden, isolated or faded.
 * @public
 */
export function serializeModelComponentDisplayState(
  context: ModelInteractionContext,
): PersistedModelComponentDisplayState | undefined {
  const unitsById = Object.fromEntries(
    context.unitOrder
      .map((unitId): [string, PersistedModelComponentDisplayUnitState] | undefined => {
        const unit = context.unitsById[unitId];
        if (!unit) {
          return undefined;
        }
        const serialized = serializeUnitDisplayState(unit);
        return serialized ? [unitId, serialized] : undefined;
      })
      .filter((entry): entry is [string, PersistedModelComponentDisplayUnitState] => entry !== undefined),
  );

  return omitEmptyComponentDisplayState({ schemaVersion: 1, unitsById });
}

function hasDisplayState(unit: ModelInteractionUnitState): boolean {
  return (
    unit.hiddenComponentIds.length > 0 ||
    unit.isolatedComponentIds.length > 0 ||
    Object.keys(unit.opacityByComponentId).length > 0
  );
}

function restoreUnitDisplayState(
  unit: ModelInteractionUnitState,
  persisted: PersistedModelComponentDisplayUnitState | undefined,
): ModelInteractionUnitState {
  const hiddenComponentIds = [...(persisted?.hiddenComponentIds ?? [])];
  const isolatedComponentIds = [...(persisted?.isolatedComponentIds ?? [])];
  const opacityByComponentId = { ...persisted?.opacityByComponentId };
  if (!unit.manifest) {
    return { ...unit, hiddenComponentIds, isolatedComponentIds, opacityByComponentId };
  }
  return {
    ...unit,
    hiddenComponentIds: pruneIdsForManifest(unit.manifest, hiddenComponentIds),
    isolatedComponentIds: pruneIdsForManifest(unit.manifest, isolatedComponentIds),
    opacityByComponentId: pruneOpacityForManifest(unit.manifest, opacityByComponentId),
  };
}

function mergeUnitStates(
  existing: ModelInteractionUnitState | undefined,
  moved: ModelInteractionUnitState,
): ModelInteractionUnitState {
  if (!existing) {
    return moved;
  }
  return {
    manifest: moved.manifest ?? existing.manifest,
    modelManifest: moved.modelManifest ?? existing.modelManifest,
    drawingManifests: { ...existing.drawingManifests, ...moved.drawingManifests },
    // The moved unit's offers are the later ones; an offer both hold keeps its moved place.
    drawingOfferOrder: [
      ...(existing.drawingOfferOrder ?? []).filter((key) => !moved.drawingOfferOrder?.includes(key)),
      ...(moved.drawingOfferOrder ?? []),
    ],
    selectedFeatureId: moved.selectedFeatureId ?? existing.selectedFeatureId,
    highlightedNetIds: [...new Set([...(existing.highlightedNetIds ?? []), ...(moved.highlightedNetIds ?? [])])],
    hoveredComponentId: moved.hoveredComponentId ?? existing.hoveredComponentId,
    hoveredFeatureId: moved.hoveredFeatureId ?? existing.hoveredFeatureId,
    selectedComponentIds: [...new Set([...existing.selectedComponentIds, ...moved.selectedComponentIds])],
    focusedComponentId: moved.focusedComponentId ?? existing.focusedComponentId,
    hiddenComponentIds: [...new Set([...existing.hiddenComponentIds, ...moved.hiddenComponentIds])],
    isolatedComponentIds: [...new Set([...existing.isolatedComponentIds, ...moved.isolatedComponentIds])],
    opacityByComponentId: { ...existing.opacityByComponentId, ...moved.opacityByComponentId },
  };
}

function rewriteSourceUnitId(unitId: string, oldPath: string, newPath: string): string {
  const oldPrefix = createSourceModelInteractionUnitId(oldPath);
  if (unitId === oldPrefix) {
    return createSourceModelInteractionUnitId(newPath);
  }
  return unitId.startsWith(`${oldPrefix}/`)
    ? createSourceModelInteractionUnitId(`${newPath}${unitId.slice(oldPrefix.length)}`)
    : unitId;
}

function matchesSourceUnitPath(unitId: string, path: string): boolean {
  const prefix = createSourceModelInteractionUnitId(path);
  return unitId === prefix || unitId.startsWith(`${prefix}/`);
}

function manifestsMatch(previous: GeometryComponentManifest | undefined, next: GeometryComponentManifest): boolean {
  return (
    previous === next ||
    (previous?.geometryHash !== undefined &&
      previous.geometryHash === next.geometryHash &&
      previous.sourceFile === next.sourceFile)
  );
}

function assignUnit({
  context,
  unitId,
  unit,
  source,
  displayChanged,
}: {
  readonly context: ModelInteractionContext;
  readonly unitId: string;
  readonly unit: ModelInteractionUnitState;
  readonly source?: ModelInteractionSource;
  readonly displayChanged?: boolean;
}): Partial<ModelInteractionContext> {
  return {
    unitsById: {
      ...context.unitsById,
      [unitId]: unit,
    },
    unitOrder: context.unitOrder.includes(unitId) ? context.unitOrder : [...context.unitOrder, unitId],
    ...withRevision({
      context,
      source,
      displayChanged: displayChanged ?? !displayStateEqual(getModelInteractionUnitState(context, unitId), unit),
    }),
  };
}

/**
 * Tracks hover, selection, focus and display state for the components of every loaded model unit.
 * @public
 */
export const modelInteractionMachine = setup({
  schemas: {
    context: types<ModelInteractionContext>(),
    events: eventSchemas<ModelInteractionEvent>(),
    input: types<ModelInteractionInput>(),
  },
}).createMachine({
  id: 'modelInteraction',
  // A defect (an effect that threw, a failed child, a send to no child) is recorded, never fatal (MC-R12). The first
  // is kept: the root cause matters more than the defects it sets off.
  onError: ({ context, event }) => ({ context: { fault: context.fault ?? describeFault(event.error) } }),
  context: ({ input }) => {
    const hydrated = hydrateUnitsFromComponentDisplay(input.componentDisplay);
    return {
      unitsById: hydrated.unitsById,
      unitOrder: hydrated.unitOrder,
      revision: 0,
      displayRevision: 0,
      lastInteractionSource: 'unknown',
    };
  },
  on: {
    loadManifest: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (manifestsMatch(unit.manifest, event.manifest) && unit.modelManifest !== undefined) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: resolveUnitManifest({ ...unit, modelManifest: event.manifest }),
          source: event.source,
        }),
      };
    },
    clearManifest: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      const holdsSelection =
        unit.selectedComponentIds.length > 0 ||
        unit.selectedFeatureId !== undefined ||
        (unit.highlightedNetIds?.length ?? 0) > 0 ||
        unit.focusedComponentId !== undefined;
      if (
        unit.manifest === undefined &&
        unit.modelManifest === undefined &&
        unit.hoveredComponentId === undefined &&
        unit.hoveredFeatureId === undefined &&
        !(event.releasesSelection === true && holdsSelection)
      ) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: releaseUnitSelection(
            resolveUnitManifest({ ...unit, modelManifest: undefined }),
            event.releasesSelection,
          ),
          source: event.source,
        }),
      };
    },
    loadDrawingManifest: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.drawingManifests?.[event.offerKey] === event.manifest) {
        return {};
      }
      const drawingManifests = { ...unit.drawingManifests, [event.offerKey]: event.manifest };
      const drawingOfferOrder = [
        ...(unit.drawingOfferOrder ?? []).filter((key) => key !== event.offerKey),
        event.offerKey,
      ];
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: resolveUnitManifest({ ...unit, drawingManifests, drawingOfferOrder }),
          source: event.source,
        }),
      };
    },
    clearDrawingManifest: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.drawingManifests?.[event.offerKey] === undefined) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: resolveUnitManifest({
            ...unit,
            drawingManifests: omitRecordKey(unit.drawingManifests, event.offerKey),
            drawingOfferOrder: (unit.drawingOfferOrder ?? []).filter((key) => key !== event.offerKey),
          }),
          source: event.source,
        }),
      };
    },
    selectFeature: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      const featureId =
        event.featureId !== undefined && hasElectricalObject(unit, event.featureId) ? event.featureId : undefined;
      if (featureId === unit.selectedFeatureId || (event.featureId !== undefined && featureId === undefined)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: { ...unit, selectedFeatureId: featureId },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    setHighlightedNets: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      const highlightedNetIds = [...new Set(event.netIds)].filter((id) => hasElectricalObject(unit, id));
      if (arraysEqual(unit.highlightedNetIds ?? [], highlightedNetIds)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: { ...unit, highlightedNetIds },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    restoreComponentDisplay: ({ context, event }) => {
      const persistedUnits = event.componentDisplay?.unitsById ?? {};
      const unitOrder = [...new Set([...context.unitOrder, ...Object.keys(persistedUnits)])];
      const unitsById = Object.fromEntries(
        unitOrder.map((unitId) => {
          const existing = context.unitsById[unitId] ?? createEmptyUnitState();
          return [unitId, restoreUnitDisplayState(existing, persistedUnits[unitId])];
        }),
      );
      const displayChanged = unitOrder.some((unitId) => {
        return !displayStateEqual(
          getModelInteractionUnitState(context, unitId),
          unitsById[unitId] ?? createEmptyUnitState(),
        );
      });
      if (!displayChanged && arraysEqual(context.unitOrder, unitOrder)) {
        return {};
      }
      return {
        context: {
          unitsById,
          unitOrder,
          ...withRevision({ context, displayChanged }),
        },
      };
    },
    rekeySourceUnits: ({ context, event }) => {
      const movedEntries = context.unitOrder.map((unitId): readonly [string, string] => [
        rewriteSourceUnitId(unitId, event.oldPath, event.newPath),
        unitId,
      ]);
      if (movedEntries.every(([nextUnitId, unitId]) => nextUnitId === unitId)) {
        return {};
      }
      const unitsById: Record<string, ModelInteractionUnitState> = {};
      const unitOrder: string[] = [];
      let displayChanged = false;
      for (const [nextUnitId, unitId] of movedEntries) {
        const unit = context.unitsById[unitId];
        if (!unit) {
          continue;
        }
        unitsById[nextUnitId] = mergeUnitStates(unitsById[nextUnitId], unit);
        if (!unitOrder.includes(nextUnitId)) {
          unitOrder.push(nextUnitId);
        }
        displayChanged ||= nextUnitId !== unitId && hasDisplayState(unit);
      }
      return {
        context: {
          unitsById,
          unitOrder,
          ...withRevision({ context, displayChanged }),
        },
      };
    },
    pruneSourceUnits: ({ context, event }) => {
      const removedIds = context.unitOrder.filter((unitId) => matchesSourceUnitPath(unitId, event.path));
      if (removedIds.length === 0) {
        return {};
      }
      const removed = new Set(removedIds);
      const unitsById = Object.fromEntries(
        Object.entries(context.unitsById).filter(([unitId]) => !removed.has(unitId)),
      );
      return {
        context: {
          unitsById,
          unitOrder: context.unitOrder.filter((unitId) => !removed.has(unitId)),
          ...withRevision({
            context,
            displayChanged: removedIds.some((unitId) => hasDisplayState(context.unitsById[unitId] ?? emptyUnitState)),
          }),
        },
      };
    },
    setHoveredComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      const componentId = hasComponent(unit, event.componentId) ? event.componentId : undefined;
      const featureId =
        event.featureId !== undefined && hasElectricalObject(unit, event.featureId) ? event.featureId : undefined;
      if (componentId === unit.hoveredComponentId && featureId === unit.hoveredFeatureId) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            hoveredComponentId: componentId,
            hoveredFeatureId: featureId,
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    toggleComponentSelection: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId)) {
        return {};
      }
      const selectedComponentIds = unit.selectedComponentIds.includes(event.componentId) ? [] : [event.componentId];
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            selectedComponentIds,
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    selectComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId) || arraysEqual(unit.selectedComponentIds, [event.componentId])) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            selectedComponentIds: [event.componentId],
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    clearSelection: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.selectedComponentIds.length === 0 && unit.selectedFeatureId === undefined) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            selectedComponentIds: [],
            selectedFeatureId: undefined,
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    hideComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId) || unit.hiddenComponentIds.includes(event.componentId)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            hiddenComponentIds: [...unit.hiddenComponentIds, event.componentId],
          },
          source: event.source,
        }),
      };
    },
    showComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!unit.hiddenComponentIds.includes(event.componentId)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            hiddenComponentIds: unit.hiddenComponentIds.filter((id) => id !== event.componentId),
          },
          source: event.source,
        }),
      };
    },
    showHiddenComponents: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.hiddenComponentIds.length === 0) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            hiddenComponentIds: [],
          },
          source: event.source,
        }),
      };
    },
    isolateComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            isolatedComponentIds: [event.componentId],
          },
          source: event.source,
        }),
      };
    },
    clearIsolation: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.isolatedComponentIds.length === 0) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            isolatedComponentIds: [],
          },
          source: event.source,
        }),
      };
    },
    setComponentOpacity: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId)) {
        return {};
      }
      const opacity = clampOpacity(event.opacity);
      const opacityByComponentId =
        opacity === 1
          ? omitRecordKey(unit.opacityByComponentId, event.componentId)
          : { ...unit.opacityByComponentId, [event.componentId]: opacity };
      if (recordsEqual(unit.opacityByComponentId, opacityByComponentId)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            opacityByComponentId,
          },
          source: event.source,
        }),
      };
    },
    resetComponentOpacities: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (Object.keys(unit.opacityByComponentId).length === 0) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: { ...unit, opacityByComponentId: {} },
          source: event.source,
        }),
      };
    },
    focusComponent: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (!hasComponent(unit, event.componentId)) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            focusedComponentId: event.componentId,
            selectedComponentIds: [event.componentId],
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
    clearFocus: ({ context, event }) => {
      const unit = getModelInteractionUnitState(context, event.unitId);
      if (unit.focusedComponentId === undefined) {
        return {};
      }
      return {
        context: assignUnit({
          context,
          unitId: event.unitId,
          unit: {
            ...unit,
            focusedComponentId: undefined,
          },
          source: event.source,
          displayChanged: false,
        }),
      };
    },
  },
});
