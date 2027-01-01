/**
 * The parameter a person is dragging in the Parameters pane, as the viewer of the same model shows it over the model
 * (Parameter Presentation Policy, rule 7). The pane and the viewer sit in different docks and share only the model's
 * unit actor, so the activity is kept per unit and dies with it.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { Topic } from '@taucad/events';
import type { ParameterActivity } from '@taucad/viewer/parameters/rjsf-context';
import { ViewerValuePill } from '@taucad/workbench-panes/shell/viewer-status';
import { useCad } from '#hooks/use-cad.js';

type ParameterActivityStore = Readonly<{
  get: () => ParameterActivity | undefined;
  set: (activity: ParameterActivity | undefined) => void;
  subscribe: (listener: () => void) => () => void;
}>;

/** A model's unit actor, held by identity only. */
type UnitKey = WeakKey;

const stores = new WeakMap<UnitKey, ParameterActivityStore>();

const createStore = (): ParameterActivityStore => {
  let current: ParameterActivity | undefined;
  const changes = new Topic<void>({ name: 'parameter-activity' });
  return {
    get: () => current,
    set(activity) {
      if (
        current?.pointer === activity?.pointer &&
        current?.valueText === activity?.valueText &&
        current?.isLive === activity?.isLive
      ) {
        return;
      }
      current = activity;
      changes.emit();
    },
    subscribe: (listener) => changes.subscribe(listener),
  };
};

/**
 * The activity store of one model's unit.
 *
 * @param unit - The model's unit actor, which the pane and the viewer both hold.
 * @returns The unit's store, created on first use.
 */
export const parameterActivityOf = (unit: UnitKey): ParameterActivityStore => {
  let store = stores.get(unit);
  if (store === undefined) {
    store = createStore();
    stores.set(unit, store);
  }
  return store;
};

const subscribeToNothing = (): (() => void) => () => undefined;
const noActivity = (): ParameterActivity | undefined => undefined;

/**
 * The dragged parameter of this viewer's model, in the viewer's status slot: its name and the value its row shows, and
 * "updates on release" when the model cannot follow the drag.
 *
 * @returns The pill, or nothing while no parameter of this model is dragged.
 */
export function ParameterActivityPill(): React.ReactNode {
  const cadRef = useCad();
  const subscribe = useCallback(
    (listener: () => void) =>
      cadRef === undefined ? subscribeToNothing() : parameterActivityOf(cadRef).subscribe(listener),
    [cadRef],
  );
  const activity = useSyncExternalStore(
    subscribe,
    cadRef === undefined ? noActivity : parameterActivityOf(cadRef).get,
    noActivity,
  );
  if (activity === undefined) {
    return null;
  }
  return (
    <ViewerValuePill
      label={activity.label}
      value={activity.valueText}
      note={activity.isLive ? undefined : 'Updates on release'}
    />
  );
}
