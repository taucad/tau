/* eslint-disable @typescript-eslint/naming-convention -- Route points use circuit JSON's key names. */
/** Copper layer of a routed point. */
type Layer = 'top' | 'bottom';

/** One wire end or via of a routed path, as circuit JSON spells it. */
type RoutePoint =
  | { route_type: 'wire'; x: number; y: number; width: number; layer: Layer }
  | {
      route_type: 'via';
      x: number;
      y: number;
      from_layer: Layer;
      to_layer: Layer;
      via_diameter: number;
      via_hole_diameter: number;
    };

/** The copper of one connection: what `electronics/routes.json` holds a list of. */
export type TracePath = { connection: string; route: RoutePoint[] };

const wire = (x: number, y: number) =>
  ({ route_type: 'wire', x, y, width: 0.15, layer: 'top' }) as const;

/**
 * Hand-laid copper for the 8 MHz HSE, laid before the autorouter runs: tscircuit checks crystal
 * nets for vias and length, and its autorouter does not plan for that rule. Y1 stands on its
 * side left of the MCU with the gap between its pad rows level with PH0: PH0 runs straight
 * through that gap and turns up into pad 1, PH1 steps down into pad 3, and each load capacitor
 * joins its pad from outside. Each path starts
 * and ends on a pad centre.
 */
export const hsePaths: TracePath[] = [
  {
    connection: 'U1.PH0',
    route: [wire(-6.3, 0.75), wire(-10.35, 0.75), wire(-10.35, 1.85)],
  },
  {
    connection: 'U1.PH1',
    route: [
      wire(-6.3, 0.25),
      wire(-7.6, 0.25),
      wire(-8.2, -0.35),
      wire(-8.65, -0.35),
    ],
  },
  {
    connection: 'C11.pin2',
    route: [wire(-11.6, 1.49), wire(-10.35, 1.49), wire(-10.35, 1.85)],
  },
  {
    connection: 'C12.pin1',
    route: [wire(-9.39, -1.9), wire(-8.65, -1.9), wire(-8.65, -0.35)],
  },
];
